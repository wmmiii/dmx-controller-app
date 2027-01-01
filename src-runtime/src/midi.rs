use crate::beat::SharedBeatSampler;
use crate::events::EventSink;
use crate::util::{lock_or_recover, now_ms};
use dmx_engine::{
    beat::UserBeatInput,
    midi::{ActionResult, calculate_midi_output, perform_action},
    project,
    proto::controller_bindings::input_binding::Action,
};
use midir::{MidiInput, MidiInputConnection, MidiOutput, MidiOutputConnection};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::Mutex as StdMutex;
use tokio::sync::oneshot;

const INPUT_CLIENT_NAME: &str = "DMX Controller App MIDI Input";
const OUTPUT_CLIENT_NAME: &str = "DMX Controller App MIDI Output";

#[derive(Deserialize, Serialize, Clone, PartialEq)]
pub struct MidiPortCandidate {
    id: String,
    name: String,
}

/// Shared state for MIDI input processing across all devices
struct MidiInputState {
    /// `LSB` buffers per device: `device_name` -> (channel -> value)
    lsb_buffers: HashMap<String, HashMap<u8, u8>>,
}

impl MidiInputState {
    fn new() -> Self {
        Self {
            lsb_buffers: HashMap::new(),
        }
    }

    fn get_lsb_buffer(&mut self, device_name: &str) -> &mut HashMap<u8, u8> {
        self.lsb_buffers.entry(device_name.to_string()).or_default()
    }
}

/// Per-device connection state.
#[allow(dead_code)]
struct DeviceConnection {
    input_connection: MidiInputConnection<Arc<dyn EventSink>>,
    output_connection: Arc<StdMutex<Option<MidiOutputConnection>>>,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

pub struct MidiState {
    connections: StdMutex<HashMap<String, DeviceConnection>>,
    events: Arc<dyn EventSink>,
    watcher_cancel_tx: StdMutex<Option<tokio::sync::watch::Sender<bool>>>,
    /// Shared state for MIDI input processing (Arc for sharing with callbacks)
    input_state: Arc<StdMutex<MidiInputState>>,
    beat_sampler: SharedBeatSampler,
}

impl MidiState {
    pub fn new(events: Arc<dyn EventSink>, beat_sampler: SharedBeatSampler) -> Self {
        MidiState {
            connections: StdMutex::new(HashMap::new()),
            events,
            watcher_cancel_tx: StdMutex::new(None),
            input_state: Arc::new(StdMutex::new(MidiInputState::new())),
            beat_sampler,
        }
    }

    /// Start watching for MIDI device connections and auto-reconnect
    pub fn start_device_watcher(self: &Arc<Self>) {
        let (cancel_tx, cancel_rx) = tokio::sync::watch::channel(false);

        // Store the cancel sender
        {
            let mut watcher = lock_or_recover(&self.watcher_cancel_tx, "Watcher cancel");
            *watcher = Some(cancel_tx);
        }

        let state = Arc::clone(self);
        tokio::spawn(async move {
            Self::device_watcher_loop(state, cancel_rx).await;
        });

        log::info!("MIDI device watcher started");
    }

    /// Signals the device watcher started by [`Self::start_device_watcher`] to exit.
    pub fn stop_device_watcher(&self) {
        if let Some(cancel_tx) = lock_or_recover(&self.watcher_cancel_tx, "Watcher cancel").take() {
            let _ = cancel_tx.send(true);
        }
    }

    async fn device_watcher_loop(
        state: Arc<MidiState>,
        mut cancel_rx: tokio::sync::watch::Receiver<bool>,
    ) {
        let mut known_devices: Vec<MidiPortCandidate> = Vec::new();

        loop {
            // Check for cancellation
            if *cancel_rx.borrow() {
                break;
            }

            // Get current available MIDI inputs
            if let Ok(current_devices) = list_midi_inputs() {
                // Compare port IDs as well as names, since a quickly replugged device
                // keeps its name but needs a new connection.
                let new_devices: Vec<&MidiPortCandidate> = current_devices
                    .iter()
                    .filter(|device| !known_devices.contains(device))
                    .collect();

                let disappeared_devices: Vec<&MidiPortCandidate> = known_devices
                    .iter()
                    .filter(|device| !current_devices.contains(device))
                    .collect();

                // Use device_name_to_binding keys as the auto-reconnect allowlist
                let known_controller_names: Vec<String> = project::with_project(|p| {
                    Ok(p.controller_bindings
                        .as_ref()
                        .map(|cb| cb.device_name_to_binding.keys().cloned().collect())
                        .unwrap_or_default())
                })
                .unwrap_or_else(|e| {
                    log::error!("Failed to read controller bindings, skipping reconnect: {e}");
                    Vec::new()
                });

                // Handle disconnections
                for controller_name in &known_controller_names {
                    if disappeared_devices
                        .iter()
                        .any(|d| &d.name == controller_name)
                    {
                        log::info!("MIDI controller disconnected: {controller_name}");

                        disconnect_device(&state, controller_name);
                        state.emit_connection_status(controller_name, false);
                    }
                }

                // Handle new connections - auto-reconnect any known device
                for controller_name in &known_controller_names {
                    if let Some(matching_device) =
                        new_devices.iter().find(|d| &d.name == controller_name)
                    {
                        log::info!("Auto-reconnecting to MIDI controller: {controller_name}");

                        match connect_midi_internal(&state, (*matching_device).clone()) {
                            Ok(()) => {
                                state.emit_connection_status(controller_name, true);
                            }
                            Err(e) => {
                                log::error!(
                                    "Failed to auto-reconnect to MIDI controller '{controller_name}': {e}"
                                );
                            }
                        }
                    }
                }

                known_devices = current_devices;
            }

            // Sleep for a short interval before checking again
            tokio::select! {
                () = tokio::time::sleep(tokio::time::Duration::from_secs(1)) => {},
                _ = cancel_rx.changed() => {
                    if *cancel_rx.borrow() {
                        break;
                    }
                }
            }
        }

        log::info!("MIDI device watcher loop exited");
    }

    fn emit_connection_status(&self, controller_name: &str, connected: bool) {
        self.events
            .midi_connection_status(controller_name, connected);
    }
}

pub fn list_midi_inputs() -> Result<Vec<MidiPortCandidate>, String> {
    let midi_input = MidiInput::new(INPUT_CLIENT_NAME).map_err(|e| e.to_string())?;

    let ports = midi_input
        .ports()
        .into_iter()
        .map(|p| {
            let port_name = midi_input.port_name(&p).map_err(|e| e.to_string())?;
            Ok((p.id(), port_name))
        })
        .collect::<Result<Vec<_>, String>>()?;

    Ok(name_candidates(ports))
}

/// Strips the ` client:port` address that ALSA port names end with. The kernel
/// reassigns it on replug, so it can't be part of a controller's saved identity.
fn stable_port_name(port_name: &str) -> &str {
    let is_number = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());

    match port_name.rsplit_once(' ') {
        Some((name, address))
            if address
                .split_once(':')
                .is_some_and(|(client, port)| is_number(client) && is_number(port)) =>
        {
            name
        }
        _ => port_name,
    }
}

/// Numbers identical controllers (`Name`, `Name #2`, ...) so each keeps its own bindings.
/// Skips this app's own output ports, which ALSA lists as inputs while a controller is connected.
fn name_candidates(ports: Vec<(String, String)>) -> Vec<MidiPortCandidate> {
    let mut name_counts: HashMap<String, usize> = HashMap::new();

    ports
        .into_iter()
        .filter(|(_, port_name)| !port_name.starts_with(OUTPUT_CLIENT_NAME))
        .map(|(id, port_name)| {
            let name = stable_port_name(&port_name);
            let count = name_counts.entry(name.to_string()).or_default();
            *count += 1;
            let name = match *count {
                1 => name.to_string(),
                n => format!("{name} #{n}"),
            };
            MidiPortCandidate { id, name }
        })
        .collect()
}

/// Internal connection function used by both the command and the watcher.
/// Adds a device connection without closing other existing connections.
fn connect_midi_internal(state: &MidiState, candidate: MidiPortCandidate) -> Result<(), String> {
    // Disconnect this specific device if already connected
    disconnect_device(state, &candidate.name);

    // Create MIDI input and find the port
    let midi_input = MidiInput::new(INPUT_CLIENT_NAME).map_err(|e| e.to_string())?;

    let input_port = midi_input
        .find_port_by_id(candidate.id)
        .ok_or_else(|| format!("Input port '{}' not found", candidate.name))?;
    let port_name = midi_input
        .port_name(&input_port)
        .map_err(|e| e.to_string())?;

    // Capture device name, input state, and beat sampler for the MIDI callback
    let device_name_for_callback = candidate.name.clone();
    let input_state_for_callback = Arc::clone(&state.input_state);
    let beat_sampler_for_callback = Arc::clone(&state.beat_sampler);

    let input_connection = midi_input
        .connect(
            &input_port,
            "dmx-controller-input",
            move |_timestamp, message, events: &mut Arc<dyn EventSink>| {
                events.midi_message(&device_name_for_callback, message);

                process_midi_input(
                    events.as_ref(),
                    &device_name_for_callback,
                    message,
                    &input_state_for_callback,
                    &beat_sampler_for_callback,
                );
            },
            Arc::clone(&state.events),
        )
        .map_err(|e| e.to_string())?;

    // Try to find and connect to matching output port
    let midi_output = MidiOutput::new(OUTPUT_CLIENT_NAME).map_err(|e| e.to_string())?;

    let output_connection: Arc<StdMutex<Option<MidiOutputConnection>>> =
        Arc::new(StdMutex::new(None));

    let output_ports = midi_output.ports();
    if let Some(output_port) = output_ports
        .iter()
        .find(|p| midi_output.port_name(p).is_ok_and(|name| name == port_name))
        && let Ok(conn) = midi_output.connect(output_port, "dmx-controller-output")
    {
        let mut out = output_connection
            .lock()
            .map_err(|e| format!("Failed to lock output connection: {e}"))?;
        *out = Some(conn);
    }

    // Spawn MIDI output loop for this device
    let (shutdown_tx, mut shutdown_rx) = oneshot::channel();
    let output_conn_clone = Arc::clone(&output_connection);
    let device_name_for_output = candidate.name.clone();

    tokio::spawn(async move {
        let mut interval = tokio::time::interval(tokio::time::Duration::from_millis(33));

        loop {
            tokio::select! {
                _ = interval.tick() => {
                    output_midi_state_for_device(&device_name_for_output, &output_conn_clone);
                }
                _ = &mut shutdown_rx => {
                    break;
                }
            }
        }
    });

    // Store the device connection
    let device_conn = DeviceConnection {
        input_connection,
        output_connection,
        shutdown_tx: Some(shutdown_tx),
    };

    let mut connections = state
        .connections
        .lock()
        .map_err(|e| format!("Failed to lock connections: {e}"))?;
    connections.insert(candidate.name, device_conn);

    Ok(())
}

pub fn connect_midi(state: &MidiState, candidate: MidiPortCandidate) -> Result<(), String> {
    connect_midi_internal(state, candidate)
}

pub fn disconnect_midi(state: &MidiState, device_name: &str) {
    disconnect_device(state, device_name);
}

/// Disconnect a single device by name, leaving other devices connected.
fn disconnect_device(state: &MidiState, device_name: &str) {
    let mut connections = match state.connections.lock() {
        Ok(c) => c,
        Err(e) => {
            log::error!("Failed to lock connections: {e}");
            return;
        }
    };

    if let Some(mut device_conn) = connections.remove(device_name) {
        // Signal the output loop to stop
        if let Some(tx) = device_conn.shutdown_tx.take() {
            let _ = tx.send(());
        }
        // Dropping input_connection and output_connection closes them
    }
}

/// Output MIDI state for a specific device.
fn output_midi_state_for_device(
    device_name: &str,
    output_conn: &Arc<StdMutex<Option<MidiOutputConnection>>>,
) {
    let midi_output = match calculate_midi_output(device_name, now_ms()) {
        Ok(midi_output) => midi_output,
        Err(e) => {
            log::error!("Failed to calculate MIDI output for '{device_name}': {e}");
            return;
        }
    };

    let mut output_conn = lock_or_recover(output_conn, "MIDI output connection");
    let Some(connection) = output_conn.as_mut() else {
        return;
    };

    for (channel, value) in midi_output {
        match parse_channel_address(&channel) {
            Ok(channel_address) => {
                for message in encode_output(channel_address, value) {
                    let _ = connection.send(&message);
                }
            }
            Err(e) => log::error!("Skipping MIDI output for '{device_name}': {e}"),
        }
    }
}

/// Binding keys are built as `"{command}, {data1}"`, so anything else means the
/// project carries a binding this build can't address.
fn parse_channel_address(channel: &str) -> Result<[u8; 2], String> {
    let mut parts = channel.split(", ");
    let address = (parts.next(), parts.next(), parts.next());

    match address {
        (Some(command), Some(data), None) => match (command.parse(), data.parse()) {
            (Ok(command), Ok(data)) => Ok([command, data]),
            _ => Err(format!(
                "channel address '{channel}' is not a pair of bytes"
            )),
        },
        _ => Err(format!("channel address '{channel}' is not a pair")),
    }
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn encode_output([command, data1]: [u8; 2], value: f64) -> Vec<[u8; 3]> {
    // CCs 0-31 support 14-bit resolution with LSB at CC+32
    if (176..192).contains(&command) && data1 < 32 {
        // 14-bit mode: map to 0-16383, split into MSB (bits 7-13) and LSB (bits 0-6)
        let value_14bit = (value.clamp(0.0, 1.0) * 16383.0).round() as u16;
        let msb = (value_14bit >> 7) as u8;
        let lsb = (value_14bit & 0x7F) as u8;

        vec![[command, data1, msb], [command, data1 + 32, lsb]]
    } else {
        // 7-bit mode: map to 0-127
        let value_7bit = (value.clamp(0.0, 1.0) * 127.0).round() as u8;
        vec![[command, data1, value_7bit]]
    }
}

/// Process incoming MIDI input and perform actions
fn process_midi_input(
    events: &dyn EventSink,
    device_name: &str,
    message: &[u8],
    input_state: &Arc<StdMutex<MidiInputState>>,
    beat_sampler: &SharedBeatSampler,
) {
    if message.len() < 3 {
        return;
    }

    let command = message[0];
    let data1 = message[1];
    let data2 = message[2];

    // Get binding ID for this device
    let Ok(Some(binding_id)) = project::with_project(|p| {
        Ok(p.controller_bindings
            .as_ref()
            .and_then(|cb| cb.device_name_to_binding.get(device_name).copied()))
    }) else {
        return;
    };

    // Parse MIDI message and calculate value
    let value = {
        let Ok(mut input_state_guard) = input_state.lock() else {
            return;
        };

        parse_midi_message(command, data1, data2, device_name, &mut input_state_guard)
    };

    let channel = format!("{command}, {data1}");
    let t = now_ms();

    // Perform every action bound to this input
    match perform_action(binding_id, &channel, value, t) {
        Ok(action_result) => {
            handle_action_result(events, &action_result, beat_sampler, t);
        }
        Err(e) => {
            log::error!("Failed to perform MIDI action: {e}");
        }
    }
}

/// Parse MIDI message and return its normalized value
fn parse_midi_message(
    command: u8,
    data1: u8,
    data2: u8,
    device_name: &str,
    input_state: &mut MidiInputState,
) -> f64 {
    let mut value = f64::from(data2);

    // MIDI command reference:
    // 128-143: Note Off
    // 144-159: Note On
    // 160-175: Polyphonic Aftertouch
    // 176-191: Control Change
    // 192-207: Program Change
    // 208-223: Channel Aftertouch
    // 224-239: Pitch Bend

    if (128..144).contains(&command) {
        // Note off
        value /= 127.0;
    } else if (144..160).contains(&command) {
        // Note on
        value /= 127.0;
    } else if (160..176).contains(&command) {
        // Polyphonic aftertouch/pressure
        value /= 127.0;
    } else if (176..192).contains(&command) {
        // Control Change - handle MSB/LSB for 14-bit values
        if data1 < 32 {
            // MSB (0-31) - 14-bit resolution with paired LSB at CC+32
            let lsb_buffer = input_state.get_lsb_buffer(device_name);
            let lsb = lsb_buffer.get(&(data1 + 32)).copied().unwrap_or(0);

            // 14-bit value: (MSB << 7) | LSB, range 0-16383
            let combined = (u16::from(data2) << 7) | u16::from(lsb);
            value = (f64::from(combined) / 16383.0).clamp(0.0, 1.0);
        } else if (32..64).contains(&data1) {
            // LSB (32-63) for the MSB at CC-32. 14-bit inputs are bound by their MSB, so a
            // binding on this channel means the device uses it as a standalone 7-bit fader.
            // MSB is often sent before LSB values so it will be bound first.
            let lsb_buffer = input_state.get_lsb_buffer(device_name);
            lsb_buffer.insert(data1, data2);

            value /= 127.0;
        } else {
            // Standard 7-bit CC (64-127)
            value /= 127.0;
        }
    } else {
        // Unsupported command type
        return 0.0;
    }

    value
}

/// Handle the result of the actions bound to a MIDI input
fn handle_action_result(
    events: &dyn EventSink,
    result: &ActionResult,
    beat_sampler: &SharedBeatSampler,
    t: u64,
) {
    for action in &result.actions {
        let Ok(mut sampler) = beat_sampler.lock() else {
            return;
        };

        match action {
            // We want to handle beat matching at the runtime level.
            Action::BeatMatchAction(_) => crate::beat::add_user_sample(&mut sampler, events, t),
            Action::FirstBeatAction(_) => sampler.set_input(UserBeatInput::FirstBeat { t }),
            Action::SetTempoAction(_) => {
                if let Ok(Some(beat)) = project::with_project(|project| Ok(project.live_beat)) {
                    let length_ms = beat.length_ms;
                    sampler.set_input(UserBeatInput::Tempo { length_ms });
                }
            }
            Action::TileStrengthAction(_) | Action::ColorPaletteAction(_) => {}
        }
    }

    if result.modified {
        events.project_updated();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOTE_ON: u8 = 144;
    const CONTROL_CHANGE: u8 = 176;

    fn assert_fader_value(value: f64, expected: f64) {
        assert!(
            (value - expected).abs() < 1e-9,
            "expected {expected}, got {value}"
        );
    }

    #[test]
    fn only_low_control_changes_are_sent_as_14_bit_pairs() {
        assert_eq!(encode_output([NOTE_ON, 5], 1.0), [[NOTE_ON, 5, 127]]);
        assert_eq!(
            encode_output([CONTROL_CHANGE, 48], 1.0),
            [[CONTROL_CHANGE, 48, 127]]
        );
        assert_eq!(
            encode_output([CONTROL_CHANGE, 16], 1.0),
            [[CONTROL_CHANGE, 16, 127], [CONTROL_CHANGE, 48, 127]]
        );
    }

    #[test]
    fn stable_port_name_strips_only_alsa_addresses() {
        for (port_name, expected) in [
            (
                "APC mini mk2:APC mini mk2 Control 32:0",
                "APC mini mk2:APC mini mk2 Control",
            ),
            ("APC mini mk2 Control", "APC mini mk2 Control"),
            ("Launchpad 2", "Launchpad 2"),
            ("Synth A:1", "Synth A:1"),
            ("", ""),
        ] {
            assert_eq!(stable_port_name(port_name), expected);
        }
    }

    #[test]
    fn identical_controllers_get_distinct_stable_names() {
        let names: Vec<String> = name_candidates(vec![
            ("32:0".to_string(), "APC 32:0".to_string()),
            ("36:0".to_string(), "APC 36:0".to_string()),
            ("40:0".to_string(), "Other 40:0".to_string()),
        ])
        .into_iter()
        .map(|candidate| candidate.name)
        .collect();

        assert_eq!(names, ["APC", "APC #2", "Other"]);
    }

    #[test]
    fn own_output_ports_are_not_candidates() {
        let candidates = name_candidates(vec![
            ("32:0".to_string(), "APC 32:0".to_string()),
            (
                "129:0".to_string(),
                format!("{OUTPUT_CLIENT_NAME}:dmx-controller-output 129:0"),
            ),
        ]);

        let names: Vec<&str> = candidates.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["APC"]);
    }

    #[test]
    fn standalone_fader_in_lsb_range_uses_full_range() {
        let mut state = MidiInputState::new();

        for (data, expected) in [(0, 0.0), (127, 1.0)] {
            assert_fader_value(
                parse_midi_message(CONTROL_CHANGE, 48, data, "APC mini", &mut state),
                expected,
            );
        }
    }

    #[test]
    fn msb_combines_with_buffered_lsb() {
        let mut state = MidiInputState::new();

        parse_midi_message(CONTROL_CHANGE, 48, 127, "14-bit", &mut state);

        assert_fader_value(
            parse_midi_message(CONTROL_CHANGE, 16, 127, "14-bit", &mut state),
            1.0,
        );
        assert_fader_value(
            parse_midi_message(CONTROL_CHANGE, 16, 0, "14-bit", &mut state),
            127.0 / 16383.0,
        );
    }
}
