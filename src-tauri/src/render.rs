use dmx_engine::{
    proto::RenderMode,
    render::render::{self, RENDER_MODE_REF},
};
use prost::Message;
use std::sync::PoisonError;
use tauri::ipc::Channel;

use crate::event_sink;

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub fn render_dmx(output_id: String, system_t: u64, frame: u32) -> Result<Vec<u8>, String> {
    let oid = output_id
        .parse::<u64>()
        .map_err(|e| format!("Error parsing output id: {e}"))?;

    let universe = render::render_dmx(oid, system_t, frame).map_err(|e| e.to_string())?;

    Ok(universe.to_vec())
}

#[tauri::command]
pub fn subscribe_to_render(channel: Channel) {
    event_sink::subscribe_to_render(channel);
}

#[tauri::command]
pub async fn set_render_mode(render_mode_binary: Vec<u8>) -> Result<(), String> {
    let render_mode_object = RenderMode::decode(&render_mode_binary[..])
        .map_err(|e| format!("Failed to decode render mode: {e}"))?;

    // Use a scoped block to ensure the mutex guard is dropped before any .await
    {
        let mut render_mode_mutex = RENDER_MODE_REF
            .lock()
            .unwrap_or_else(PoisonError::into_inner);

        *render_mode_mutex = render_mode_object;
    } // Mutex guard is dropped here

    Ok(())
}
