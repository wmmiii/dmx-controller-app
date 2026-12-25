use crate::util::lock_or_recover;
use dmx_engine::project;
use dmx_engine::proto::Project;
use prost::Message;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::task::JoinHandle;

const PROJECT_KEY: &str = "tmp-project-1";
const DEBOUNCE_MS: u64 = 1000;

pub trait ProjectStore: Send + Sync + 'static {
    /// `None` when the store holds no project yet.
    fn load(&self) -> Result<Option<Project>, String>;
    fn queue_write(&self, project: &Project);
    fn flush_sync(&self, project: &Project);
}

pub fn load_into_engine(store: &dyn ProjectStore) -> Result<(), String> {
    match store.load()? {
        Some(stored) => {
            project::load(stored)?;
            project::ensure_project_exists()?;
        }
        None => {
            project::new_project()?;
        }
    }

    Ok(())
}

#[derive(Default)]
struct Pending {
    project_binary: Option<Vec<u8>>,
    debounce: Option<JoinHandle<()>>,
}

pub struct DiskProjectStore {
    path: PathBuf,
    pending: Arc<Mutex<Pending>>,
}

impl DiskProjectStore {
    #[must_use]
    pub fn new(app_data_dir: &Path) -> Self {
        Self {
            path: app_data_dir.join(PROJECT_KEY),
            pending: Arc::new(Mutex::new(Pending::default())),
        }
    }

    fn lock_pending(&self) -> std::sync::MutexGuard<'_, Pending> {
        lock_or_recover(&self.pending, "Project store")
    }

    fn write(path: &Path, data: &[u8]) {
        if let Some(dir) = path.parent()
            && let Err(e) = std::fs::create_dir_all(dir)
        {
            log::error!("Failed to create project directory: {e}");
            return;
        }

        // Renamed over the target so a crash mid-write can't truncate it.
        let temporary = path.with_extension(format!("{}.tmp", std::process::id()));
        let result = std::fs::File::create(&temporary)
            .and_then(|mut file| {
                file.write_all(data)?;
                file.sync_all()
            })
            .and_then(|()| std::fs::rename(&temporary, path));

        if let Err(e) = result {
            log::error!("Failed to write project: {e}");
            let _ = std::fs::remove_file(&temporary);
        }
    }
}

impl ProjectStore for DiskProjectStore {
    /// Empty bytes decode happily into a `Project` carrying no scenes,
    /// palettes or patches, so a zero-length autosave reads as `None`.
    fn load(&self) -> Result<Option<Project>, String> {
        let project_binary = match std::fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => {
                return Err(format!(
                    "Failed to read project at {}: {e}",
                    self.path.display()
                ));
            }
        };

        if project_binary.is_empty() {
            return Ok(None);
        }

        Project::decode(project_binary.as_slice())
            .map(Some)
            .map_err(|e| format!("Failed to decode project: {e}"))
    }

    fn queue_write(&self, project: &Project) {
        let mut pending = self.lock_pending();
        pending.project_binary = Some(project.encode_to_vec());

        if let Some(handle) = pending.debounce.take() {
            handle.abort();
        }

        let shared = Arc::clone(&self.pending);
        let path = self.path.clone();
        pending.debounce = Some(tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(DEBOUNCE_MS)).await;

            let mut pending = lock_or_recover(&shared, "Project store");
            if let Some(data) = pending.project_binary.take() {
                Self::write(&path, &data);
            }
            pending.debounce = None;
        }));
    }

    fn flush_sync(&self, project: &Project) {
        let mut pending = self.lock_pending();

        if let Some(handle) = pending.debounce.take() {
            handle.abort();
        }
        pending.project_binary = None;

        Self::write(&self.path, &project.encode_to_vec());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_replaces_the_target_and_leaves_no_temporary_file() {
        let dir = std::env::temp_dir().join(format!("dmx-project-store-{}", std::process::id()));
        let path = dir.join(PROJECT_KEY);

        DiskProjectStore::write(&path, b"first");
        DiskProjectStore::write(&path, b"second");
        assert_eq!(std::fs::read(&path).unwrap(), b"second");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);

        // A directory can't be renamed over, which forces the failure path.
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        DiskProjectStore::write(&path, b"third");
        assert!(path.is_dir());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
