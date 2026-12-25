use prost::Message;
use std::{
    sync::{LazyLock, Mutex, MutexGuard, PoisonError},
    time::{SystemTime, UNIX_EPOCH},
};

use crate::{
    palette::DEFAULT_COLOR_PALETTE,
    project_util::rand_id,
    proto::{
        BeatMetadata, ControllerBindingsMap, ControllerMapping, FixtureDefinitions, Patch, Project,
        Scene,
    },
};

const MAX_UNDO: usize = 100;

/// Represents a single operation in the undo stack
struct Operation {
    /// Binary protobuf representation of the project state (without assets)
    project_state: Vec<u8>,
    /// Human-readable description of the operation
    description: String,
}

/// Represents the current undo/redo availability state
#[derive(Debug, Clone)]
pub struct UndoState {
    pub can_undo: bool,
    pub can_redo: bool,
    pub undo_description: Option<String>,
    pub redo_description: Option<String>,
}

/// Result returned from undo/redo operations
#[derive(Debug)]
pub struct UndoRedoResult {
    /// Binary protobuf of the restored project state
    pub project_binary: Vec<u8>,
    /// Description of the operation that was undone/redone
    pub description: String,
}

/// Internal state for project management
struct ProjectState {
    /// Current project state
    project: Project,
    /// Stack of previous states for undo/redo
    operation_stack: Vec<Operation>,
    /// Current position in the operation stack (-1 means no operations yet)
    operation_index: i32,
    /// Number of times a whole project was loaded or created
    load_count: u64,
}

/// Global project state - the authoritative source of truth
static PROJECT_STATE: LazyLock<Mutex<ProjectState>> = LazyLock::new(|| {
    Mutex::new(ProjectState {
        project: Project::default(),
        operation_stack: Vec::new(),
        operation_index: -1,
        load_count: 0,
    })
});

/// Recovers from poison: rendering runs under this lock, and one panicking frame
/// must not block every later save.
fn lock_project_state() -> MutexGuard<'static, ProjectState> {
    PROJECT_STATE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Serializes the tests that touch the process-global `PROJECT_STATE`.
#[cfg(test)]
pub(crate) fn lock_test_state() -> MutexGuard<'static, ()> {
    static TEST_STATE_LOCK: Mutex<()> = Mutex::new(());
    TEST_STATE_LOCK
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// Atomically applies a change to the current project.
///
/// # Arguments
/// * `description` - Human-readable description of the change (for the undo stack)
/// * `undoable` - Whether this change should be added to the undo stack
/// * `f` - Mutates the live project in place; its return value is passed through
pub fn save<T, F>(description: &str, undoable: bool, f: F) -> Result<T, String>
where
    F: FnOnce(&mut Project) -> Result<T, String>,
{
    let mut state = lock_project_state();

    let result = f(&mut state.project)?;

    if undoable {
        let project_binary = state.project.encode_to_vec();
        // Remove any redo operations (everything after current index)
        #[allow(clippy::cast_sign_loss)]
        let current_idx = (state.operation_index + 1) as usize;
        if current_idx < state.operation_stack.len() {
            state.operation_stack.truncate(current_idx);
        }

        state.operation_stack.push(Operation {
            project_state: project_binary,
            description: description.to_string(),
        });

        // Enforce MAX_UNDO limit
        if state.operation_stack.len() > MAX_UNDO {
            state.operation_stack.remove(0);
        } else {
            state.operation_index += 1;
        }
    }

    Ok(result)
}

/// Replaces the whole project with a snapshot decoded from `project_binary`.
///
/// # Arguments
/// * `project_binary` - Binary protobuf representation of the project
/// * `description` - Human-readable description of the change
/// * `undoable` - Whether this operation should be added to the undo stack
pub fn save_snapshot(
    project_binary: &[u8],
    description: &str,
    undoable: bool,
) -> Result<(), String> {
    let project =
        Project::decode(project_binary).map_err(|e| format!("Failed to decode project: {e}"))?;

    save(description, undoable, move |p| {
        *p = project;
        Ok(())
    })
}

/// Updates project state without persistence or undo tracking.
/// Used for live updates (e.g., MIDI continuous inputs causing the project to update rapidly).
///
/// # Arguments
/// * `project_binary` - Binary protobuf representation of the project
pub fn update(project_binary: &[u8]) -> Result<(), String> {
    let project =
        Project::decode(project_binary).map_err(|e| format!("Failed to decode project: {e}"))?;

    let mut state = lock_project_state();

    state.project = project;

    Ok(())
}

/// Undoes the last operation, restoring the previous state.
/// Returns the restored project binary and description if successful.
pub fn undo() -> Result<UndoRedoResult, String> {
    let mut state = lock_project_state();

    if state.operation_index <= 0 {
        return Err("Nothing to undo".to_string());
    }

    // Get the description of what we're undoing
    #[allow(clippy::cast_sign_loss)]
    let undo_description = state.operation_stack[state.operation_index as usize]
        .description
        .clone();

    // Move index back and get previous state
    state.operation_index -= 1;
    #[allow(clippy::cast_sign_loss)]
    let prev_state = &state.operation_stack[state.operation_index as usize];

    // Decode and update current project
    let project = Project::decode(&prev_state.project_state[..])
        .map_err(|e| format!("Failed to decode project: {e}"))?;

    let result = UndoRedoResult {
        project_binary: prev_state.project_state.clone(),
        description: format!("Undo: {undo_description}"),
    };

    state.project = project;

    Ok(result)
}

/// Redoes the previously undone operation.
/// Returns the restored project binary and description if successful.
pub fn redo() -> Result<UndoRedoResult, String> {
    let mut state = lock_project_state();

    #[allow(clippy::cast_possible_wrap)]
    if state.operation_index >= (i32::try_from(state.operation_stack.len()).unwrap()) - 1 {
        return Err("Nothing to redo".to_string());
    }

    // Move index forward
    state.operation_index += 1;
    #[allow(clippy::cast_sign_loss)]
    let next_state = &state.operation_stack[state.operation_index as usize];

    // Decode and update current project
    let project = Project::decode(&next_state.project_state[..])
        .map_err(|e| format!("Failed to decode project: {e}"))?;

    let result = UndoRedoResult {
        project_binary: next_state.project_state.clone(),
        description: format!("Redo: {}", next_state.description),
    };

    state.project = project;

    Ok(result)
}

/// Loads a project, resetting the undo stack.
/// Used when opening a new project or initializing from storage.
///
/// # Arguments
/// * `project` - The project to load as the new authoritative state
pub fn load(project: Project) -> Result<(), String> {
    let mut state = lock_project_state();

    // Reset the undo stack with this as the initial state
    state.operation_stack.clear();
    state.operation_stack.push(Operation {
        project_state: project.encode_to_vec(),
        description: "Open project".to_string(),
    });
    state.operation_index = 0;

    state.project = project;
    state.load_count += 1;

    Ok(())
}

/// Returns the current undo/redo availability state.
pub fn get_undo_state() -> Result<UndoState, String> {
    let state = lock_project_state();

    let can_undo = state.operation_index > 0;

    #[allow(clippy::cast_possible_truncation)]
    let can_redo =
        state.operation_index < (i32::try_from(state.operation_stack.len()).unwrap()) - 1;

    let undo_description = if state.operation_index >= 0 {
        #[allow(clippy::cast_sign_loss)]
        Some(
            state.operation_stack[state.operation_index as usize]
                .description
                .clone(),
        )
    } else {
        None
    };

    let redo_description = if can_redo {
        #[allow(clippy::cast_sign_loss)]
        Some(
            state.operation_stack[(state.operation_index + 1) as usize]
                .description
                .clone(),
        )
    } else {
        None
    };

    Ok(UndoState {
        can_undo,
        can_redo,
        undo_description,
        redo_description,
    })
}

/// Executes a closure with a reference to the current project state.
/// This avoids cloning the project, making it suitable for hot paths like rendering.
///
/// The lock is held for the duration of the closure, so callers should
/// avoid blocking operations or acquiring other locks within the closure.
pub fn with_project<T, F>(f: F) -> Result<T, String>
where
    F: FnOnce(&Project) -> Result<T, String>,
{
    let state = lock_project_state();
    f(&state.project)
}

/// Returns the current project as a binary protobuf.
pub fn get() -> Result<Vec<u8>, String> {
    let state = lock_project_state();
    Ok(state.project.encode_to_vec())
}

/// Like [`get`], with a count that changes only when a project is loaded or
/// created, not when it is edited.
#[must_use]
pub fn get_with_load_count() -> (Vec<u8>, u64) {
    let state = lock_project_state();
    (state.project.encode_to_vec(), state.load_count)
}

/// Executes a closure with mutable access to the project.
/// Returns the result of the closure along with whether the project was modified.
///
/// The closure should return a tuple of (result, modified) where modified indicates
/// whether the project state changed and needs to be broadcast.
pub fn with_project_mut<T, F>(f: F) -> Result<T, String>
where
    F: FnOnce(&mut Project) -> Result<T, String>,
{
    let mut state = lock_project_state();

    f(&mut state.project)
}

/// Creates and loads a default project if none exists.
/// Returns true if a new project was created, false if one already existed.
pub fn ensure_project_exists() -> Result<bool, String> {
    // Check if project already has a name (meaning it was loaded)
    let already_loaded = {
        let state = lock_project_state();
        !state.project.name.is_empty()
    };

    if already_loaded {
        return Ok(false);
    }

    new_project()?;
    Ok(true)
}

/// Creates a minimal default project.
#[allow(clippy::cast_possible_truncation)]
fn create_default_project() -> Result<Project, String> {
    use std::collections::HashMap;

    let t = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as u64;

    let scene_id = rand_id();
    let palette_id = rand_id();
    let patch_id = rand_id();

    let mut color_palettes = Vec::new();
    let mut default_palette = DEFAULT_COLOR_PALETTE.clone();
    default_palette.id = palette_id;
    color_palettes.push(default_palette);

    let mut scenes = HashMap::new();
    scenes.insert(
        scene_id,
        Scene {
            name: "Default scene".to_string(),
            color_palettes,
            active_color_palette: palette_id,
            last_active_color_palette: palette_id,
            color_palette_transition_duration_ms: 3000,
            controller_bindings: Some(ControllerBindingsMap {
                bindings: HashMap::new(),
            }),
            ..Default::default()
        },
    );

    let mut patches = HashMap::new();
    patches.insert(
        patch_id,
        Patch {
            name: "Default Patch".to_string(),
            ..Default::default()
        },
    );

    Ok(Project {
        name: "Untitled Project".to_string(),
        active_patch: patch_id,
        patches,
        fixture_definitions: Some(FixtureDefinitions {
            dmx_fixture_definitions: HashMap::new(),
        }),
        scenes,
        active_scene: scene_id,
        live_beat: Some(BeatMetadata {
            length_ms: 500.0, // 120 BPM
            #[allow(clippy::cast_possible_truncation)]
            offset_ms: t,
        }),
        prev_live_beat: Some(BeatMetadata {
            length_ms: 500.0, // 120 BPM
            #[allow(clippy::cast_possible_truncation)]
            offset_ms: t,
        }),
        controller_mapping: Some(ControllerMapping {
            controller_to_binding: HashMap::new(),
            binding_names: HashMap::new(),
        }),
        live_page_controller_bindings: Some(ControllerBindingsMap {
            bindings: HashMap::new(),
        }),
        ..Default::default()
    })
}

/// Resets the project to a fresh default state, clearing the undo stack.
/// Returns the new project as a binary protobuf.
pub fn new_project() -> Result<Vec<u8>, String> {
    let default_project = create_default_project()?;
    let project_binary = default_project.encode_to_vec();

    let mut state = lock_project_state();

    state.project = default_project;
    state.load_count += 1;

    // Reset undo stack with the new default as the initial state
    state.operation_stack.clear();
    state.operation_stack.push(Operation {
        project_state: project_binary.clone(),
        description: "New project".to_string(),
    });
    state.operation_index = 0;

    Ok(project_binary)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_project(name: &str) -> Project {
        Project {
            name: name.to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn save_succeeds_after_a_reader_panics() {
        let _guard = lock_test_state();
        load(test_project("before")).unwrap();

        let reader = std::thread::spawn(|| with_project::<(), _>(|_| panic!("render failed")));
        assert!(reader.join().is_err());

        save_snapshot(&test_project("after").encode_to_vec(), "Rename", true).unwrap();
        assert_eq!(with_project(|p| Ok(p.name.clone())).unwrap(), "after");
    }

    #[test]
    fn load_sets_current_project() {
        let _guard = lock_test_state();

        load(test_project("loaded-project")).unwrap();

        let stored = Project::decode(get().unwrap().as_slice()).unwrap();
        assert_eq!(stored, test_project("loaded-project"));
    }

    #[test]
    fn load_count_changes_on_load_but_not_on_edits() {
        let _guard = lock_test_state();

        load(test_project("same")).unwrap();
        let (_, first) = get_with_load_count();

        save_snapshot(&test_project("edited").encode_to_vec(), "Edit", true).unwrap();
        update(&test_project("previewed").encode_to_vec()).unwrap();
        undo().unwrap();
        redo().unwrap();
        assert_eq!(get_with_load_count().1, first);

        load(test_project("same")).unwrap();
        assert_eq!(get_with_load_count().1, first + 1);

        new_project().unwrap();
        assert_eq!(get_with_load_count().1, first + 2);
    }

    #[test]
    fn load_resets_undo_stack_to_single_entry() {
        let _guard = lock_test_state();

        load(test_project("initial")).unwrap();

        let undo_state = get_undo_state().unwrap();
        assert!(
            !undo_state.can_undo,
            "a freshly loaded project has nothing to undo"
        );
        assert!(
            !undo_state.can_redo,
            "a freshly loaded project has nothing to redo"
        );
        assert!(undo().is_err(), "undo should fail with no prior operations");
    }

    #[test]
    fn load_discards_prior_undo_history() {
        let _guard = lock_test_state();

        // Seed some undoable history on top of an initial project.
        load(test_project("original")).unwrap();
        save_snapshot(&test_project("edit-1").encode_to_vec(), "Edit 1", true).unwrap();
        save_snapshot(&test_project("edit-2").encode_to_vec(), "Edit 2", true).unwrap();
        assert!(get_undo_state().unwrap().can_undo);

        // Loading a new project must wipe the accumulated history.
        load(test_project("replacement")).unwrap();

        let undo_state = get_undo_state().unwrap();
        assert!(!undo_state.can_undo);
        assert!(!undo_state.can_redo);
        assert_eq!(
            Project::decode(get().unwrap().as_slice()).unwrap(),
            test_project("replacement")
        );
    }

    #[test]
    fn save_then_undo_returns_to_loaded_project() {
        let _guard = lock_test_state();

        load(test_project("base")).unwrap();
        save_snapshot(&test_project("modified").encode_to_vec(), "Modify", true).unwrap();

        let undone = undo().unwrap();
        assert_eq!(
            Project::decode(undone.project_binary.as_slice()).unwrap(),
            test_project("base"),
            "undoing the only edit restores the loaded project"
        );
    }
}
