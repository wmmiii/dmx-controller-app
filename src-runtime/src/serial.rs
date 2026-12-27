use crate::util::lock_or_recover;
use dmx_engine::project;
use dmx_engine::proto::SerialDmxOutput;
use dmx_engine::proto::output::Output as ProtoOutput;
use open_dmx::DMXSerial;
use serialport::available_ports;
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Default)]
pub struct SerialState {
    dmx_ports: std::sync::Mutex<HashMap<String, (String, DMXSerial)>>, // output_id -> (port_name, connection)
    available_ports: std::sync::Mutex<Vec<String>>,
    watcher_cancel_tx: std::sync::Mutex<Option<tokio::sync::watch::Sender<bool>>>,
}

impl SerialState {
    /// Start watching for new serial ports and auto-binding
    pub fn start_port_watcher(self: &Arc<Self>) {
        let (cancel_tx, cancel_rx) = tokio::sync::watch::channel(false);

        // Store the cancel sender
        {
            let mut watcher = lock_or_recover(&self.watcher_cancel_tx, "Watcher cancel");
            *watcher = Some(cancel_tx);
        }

        let state = Arc::clone(self);
        tokio::spawn(async move {
            Self::port_watcher_loop(state, cancel_rx).await;
        });

        log::info!("Serial port watcher started");
    }

    /// Signals the device watcher started by [`Self::start_port_watcher`] to exit.
    pub fn stop_port_watcher(&self) {
        if let Some(cancel_tx) = lock_or_recover(&self.watcher_cancel_tx, "Watcher cancel").take() {
            let _ = cancel_tx.send(true);
        }
    }

    async fn port_watcher_loop(
        state: Arc<SerialState>,
        mut cancel_rx: tokio::sync::watch::Receiver<bool>,
    ) {
        loop {
            // Check for cancellation
            if *cancel_rx.borrow() {
                break;
            }

            // Get current available ports
            if let Ok(current_ports) = available_ports() {
                let current_port_names: Vec<String> =
                    current_ports.into_iter().map(|p| p.port_name).collect();
                let known_ports = std::mem::replace(
                    &mut *lock_or_recover(&state.available_ports, "Available ports"),
                    current_port_names.clone(),
                );

                // Find newly appeared ports
                let new_ports: Vec<String> = current_port_names
                    .iter()
                    .filter(|port| !known_ports.contains(port))
                    .cloned()
                    .collect();

                // Find disappeared ports
                let disappeared_ports: Vec<String> = known_ports
                    .iter()
                    .filter(|port| !current_port_names.contains(port))
                    .cloned()
                    .collect();

                // Close ports that have disappeared
                if !disappeared_ports.is_empty() {
                    log::info!("Detected disconnected serial ports: {disappeared_ports:?}");

                    state.close_disconnected_ports(&disappeared_ports);
                }

                // If there are new ports, try to auto-bind
                if !new_ports.is_empty() {
                    log::info!("Detected new serial ports: {new_ports:?}");

                    if let Err(e) = state.auto_bind_serial_outputs() {
                        log::error!("Failed to auto-bind after port detection: {e}");
                    }
                }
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

        log::info!("Port watcher loop exited");
    }

    // TODO: Lock each output separately. A write holds `dmx_ports` for ~30ms, so multiple adapters
    // slow each other down.
    pub(crate) fn output_dmx(&self, output_id: &str, data: &[u8]) -> Result<(), String> {
        let mut ports = self
            .dmx_ports
            .lock()
            .map_err(|e| format!("Failed to lock DMX ports: {e}"))?;
        match ports.get_mut(output_id) {
            Some((_port_name, dmx_serial)) => {
                let mut dmx_data = [0u8; 512];
                let copy_len = std::cmp::min(data.len(), 512);
                dmx_data[..copy_len].copy_from_slice(&data[..copy_len]);

                dmx_serial.set_channels(dmx_data);
                dmx_serial
                    .update()
                    .map_err(|_| "DMX device disconnected".to_string())?;
                Ok(())
            }
            None => Err("Output not bound to any port".to_string()),
        }
    }

    /// Attempt to open a port for the given output
    pub fn try_open_port(&self, output_id: &str, port_name: &str) -> Result<(), String> {
        match DMXSerial::open_sync(port_name) {
            Ok(dmx_port) => {
                let mut ports = self
                    .dmx_ports
                    .lock()
                    .map_err(|e| format!("Failed to lock DMX ports: {e}"))?;

                ports.insert(output_id.to_string(), (port_name.to_string(), dmx_port));
                log::info!("Bound output '{output_id}' to port '{port_name}'");
                Ok(())
            }
            Err(e) => Err(format!("Failed to open DMX port '{port_name}': {e}")),
        }
    }

    /// Get the port name that the output is currently bound to
    pub fn get_bound_port_name(&self, output_id: &str) -> Option<String> {
        let ports = lock_or_recover(&self.dmx_ports, "DMX ports");
        ports.get(output_id).map(|(port_name, _)| port_name.clone())
    }

    /// Close a port if it's open
    pub fn try_close_port(&self, output_id: &str) -> Result<(), String> {
        let mut ports = self
            .dmx_ports
            .lock()
            .map_err(|e| format!("Failed to lock DMX ports: {e}"))?;

        if ports.remove(output_id).is_some() {
            log::info!("Closed port for output '{output_id}'");
        }
        Ok(())
    }

    /// Close ports that have been disconnected
    fn close_disconnected_ports(&self, disconnected_port_names: &[String]) {
        // Extract outputs to close from project (avoid holding lock during I/O)
        let outputs_to_close: Vec<(String, String)> = match project::with_project(|project| {
            let Some(active_patch) = project.patches.get(&project.active_patch) else {
                let active_patch_id = project.active_patch;
                log::warn!("Active patch {active_patch_id} not found");
                return Ok(Vec::new());
            };

            let mut to_close = Vec::new();
            for (output_id, output) in &active_patch.outputs {
                if let Some(ProtoOutput::SerialDmxOutput(SerialDmxOutput {
                    fixtures: _,
                    last_port: Some(last_port),
                })) = &output.output
                    && !last_port.is_empty()
                    && disconnected_port_names.contains(last_port)
                {
                    to_close.push((output_id.to_string(), last_port.clone()));
                }
            }
            Ok(to_close)
        }) {
            Ok(outputs) => outputs,
            Err(e) => {
                log::error!("Failed to get project while closing disconnected ports: {e}");
                return;
            }
        };

        // Close ports outside the project lock
        for (output_id_str, last_port) in outputs_to_close {
            if let Err(e) = self.try_close_port(&output_id_str) {
                log::error!("Failed to close disconnected port for output '{output_id_str}': {e}");
            } else {
                log::info!(
                    "Closed port '{last_port}' for output '{output_id_str}' due to disconnection"
                );
            }
        }
    }

    /// Auto-bind serial outputs to their last known ports if available
    pub fn auto_bind_serial_outputs(&self) -> Result<(), String> {
        let available_port_names =
            lock_or_recover(&self.available_ports, "Available ports").clone();

        // Extract serial output configurations from project (avoid holding lock during I/O)
        // Returns: Vec<(output_id, desired_port)>
        let serial_outputs: Vec<(String, Option<String>)> = project::with_project(|project| {
            let Some(active_patch) = project.patches.get(&project.active_patch) else {
                let active_patch_id = project.active_patch;
                log::warn!("Active patch {active_patch_id} not found, skipping auto-bind");
                return Ok(Vec::new());
            };

            let mut outputs = Vec::new();
            for (output_id, output) in &active_patch.outputs {
                if !output.enabled {
                    continue;
                }
                if let Some(ProtoOutput::SerialDmxOutput(SerialDmxOutput {
                    fixtures: _,
                    last_port,
                })) = &output.output
                {
                    outputs.push((output_id.to_string(), last_port.clone()));
                }
            }
            Ok(outputs)
        })?;

        // Process each serial output outside the project lock
        for (output_id_str, desired_port_option) in serial_outputs {
            let current_port = self.get_bound_port_name(&output_id_str);

            // An empty `last_port` means the same thing as an absent one, so
            // both collapse to None and every arm below binds what it needs.
            let desired_port = desired_port_option
                .as_deref()
                .filter(|port| !port.is_empty());

            let needs_rebind = match (&current_port, desired_port) {
                (None, None) => false,   // Not bound and no port desired - nothing to do
                (None, Some(_)) => true, // Not bound but should be - bind it
                (Some(current), None) => {
                    // Bound but no port desired - unbind it
                    log::debug!(
                        "Output '{output_id_str}' has no last_port set, closing port '{current}'"
                    );
                    let _ = self.try_close_port(&output_id_str);
                    false
                }
                (Some(current), Some(desired)) => current != desired,
            };

            if let Some(desired_port) = desired_port
                && needs_rebind
            {
                // Check if the desired port is available
                if available_port_names.iter().any(|port| port == desired_port) {
                    // Close any existing port binding first
                    if let Some(current) = current_port {
                        log::debug!(
                            "Output '{output_id_str}' changing port from '{current}' to '{desired_port}'"
                        );
                        let _ = self.try_close_port(&output_id_str);
                    }

                    // Attempt to bind to the desired port
                    match self.try_open_port(&output_id_str, desired_port) {
                        Ok(()) => {
                            log::info!(
                                "Successfully auto-bound output '{output_id_str}' to port '{desired_port}'"
                            );
                        }
                        Err(e) => {
                            log::warn!(
                                "Failed to auto-bind output '{output_id_str}' to port '{desired_port}': {e}"
                            );
                        }
                    }
                } else {
                    log::debug!(
                        "Desired port '{desired_port}' for output '{output_id_str}' not available"
                    );
                    // Close port if it's open but the desired port is not available
                    if current_port.is_some() {
                        let _ = self.try_close_port(&output_id_str);
                    }
                }
            }
        }

        Ok(())
    }
}

pub fn list_ports() -> Result<Vec<String>, String> {
    match available_ports() {
        Ok(ports) => {
            let port_names: Vec<String> = ports.into_iter().map(|port| port.port_name).collect();
            Ok(port_names)
        }
        Err(e) => Err(e.to_string()),
    }
}
