# MIDI feedback plan (temporary, delete before merging)

Goal: replace the "mirror the input value" MIDI output with per-model output, so AKAI RGB pads work without breaking X-Touch motorized faders or unknown controllers.

**Split:** you write the interfaces (layers 1-5), Claude fills in the implementations and tests.

Code below is a suggested starting point, not a fixed design.

## Decisions

Agreed:

- Label each controller with a **model**, not a manufacturer. The same bytes differ within a brand (`96 00 05` is solid red on an APC Key 25 mk2, pulsing red on an APC40 mk2).
- **Guess the model from the port name once**, when the controller is first added, and store it in the proto. Names vary by driver, so the user can change it.
- Add best-effort models for common controllers. Hardware available for testing: APC40 mk2, X-Touch Compact, DDJ-FLX4.

Proposed by Claude, not yet confirmed:

- [ ] Put the APC40 mk2 in Ableton mode on connect. All buttons become momentary and the host owns the button LEDs. Cost: Device Knobs stop changing MIDI channel with track selection, so some existing bindings may need redoing.
- [ ] Pad colors: a palette button shows its own primary color; a tile shows the active palette's primary. Dim when off, bright when on.
- [ ] Unrecognized controllers use Generic and never receive SysEx.
- [ ] Skip MIDI Device Inquiry for now. Port name plus manual override should be enough.

## Interface layers

### 1. Proto (`proto/controller.proto`)

```proto
enum ControllerModel {
  CONTROLLER_MODEL_UNSPECIFIED = 0; // Saved before models existed
  CONTROLLER_MODEL_GENERIC = 1;
  CONTROLLER_MODEL_AKAI_APC40_MK2 = 2;
  CONTROLLER_MODEL_AKAI_APC_KEY_25_MK2 = 3;
  CONTROLLER_MODEL_AKAI_APC_MINI_MK2 = 4;
  CONTROLLER_MODEL_BEHRINGER_X_TOUCH_COMPACT = 5;
  CONTROLLER_MODEL_PIONEER_DDJ_FLX4 = 6;
}

message ControllerMapping {
  // ...existing fields
  map<uint64, ControllerModel> binding_models = 6; // Keyed by binding ID
}
```

- The prefix is needed: `InputType` already claims the bare name `UNSPECIFIED` in this package.
- `UNSPECIFIED` only occurs in older projects. Treat it as "guess from the name" at runtime, which also covers headless (it can't save).

### 2. Engine: what a control should show (`src-engine/src/midi.rs`)

```rust
pub struct ControlFeedback {
    pub level: f64,                  // 0.0-1.0, as today
    pub color: Option<proto::Color>, // Full-brightness hue; None if the action has no color
}

pub fn calculate_midi_output(controller_name: &str, t: u64)
    -> Result<HashMap<String, ControlFeedback>, String>;
```

- No device knowledge here. `level` stays separate from `color`, so each profile decides how to dim.
- `ColorPalette` currently always reports `1.0`. It should report whether that palette is active.
- `palette::interpolated_scene_palette` already gives the active palette mid-fade.

### 3. Runtime: model to bytes (`src-runtime/src/midi/`)

```rust
pub struct ControlAddress { pub status: u8, pub data1: u8 } // Parsed from "144, 5"

pub fn guess_controller_model(port_name: &str) -> ControllerModel; // Falls back to Generic

pub trait ControllerProfile: Send + Sync {
    /// Sent once per connection, before any feedback.
    fn init_messages(&self) -> Vec<Vec<u8>> { Vec::new() }
    /// Sent before disconnecting or switching to another model.
    fn shutdown_messages(&self) -> Vec<Vec<u8>> { Vec::new() }
    fn encode(&self, address: ControlAddress, feedback: &ControlFeedback) -> Vec<Vec<u8>>;
    /// Whether CC 0-31 pairs with CC+32 as a 14-bit value, for input and output.
    fn uses_14_bit_cc(&self) -> bool { true }
}

pub fn profile_for(model: ControllerModel) -> &'static dyn ControllerProfile;
```

This lives in `src-runtime` because `encode_output` is already there and WASM doesn't need it.

### 4. Runtime: per-connection output state

```rust
struct OutputState {
    model: ControllerModel,
    last_sent: HashMap<ControlAddress, Vec<Vec<u8>>>,
}
```

Used by the 33 ms loop in `connect_midi_internal`:

- Send only what changed. Today every value is resent each tick.
- When a control is touched, drop its `last_sent` entry so it is resent. Some devices change their own LEDs. The input callback therefore needs access to this state.
- When the model changes, send `shutdown_messages`, then the new `init_messages`, and clear `last_sent`. This lets a correction in the UI apply without reconnecting.
- When a binding disappears (e.g. on scene change), turn off its button LED. Don't send anything to CCs, or a motorized fader would jump.

### 5. Frontend

- `MidiPortCandidate` gains `model`, filled in by `list_midi_inputs`, so name matching exists only in Rust.
- `ControllerContext.getOrCreateBindingId` stores `candidate.model` in `bindingModels`. Disconnecting deletes it along with the name.
- `ControllerPage`: a model `Select` beside each connected device.
- **Your call:** the 14-bit CC parsing is duplicated in `ControllerContext.tsx` and `src-runtime/src/midi.rs`, and both now depend on the model. I suggest sending the parsed value and control type in the `midi-message` event and deleting the TypeScript copy. That changes `EventSink::midi_message`.

## Profiles

| Model | Init | Buttons | CCs |
|---|---|---|---|
| Generic | none | 127 if level > 0.5, else 0 | As today, incl. 14-bit |
| APC40 mk2 | Ableton mode | RGB pads: nearest palette color. Others: 0/127 | 7-bit only |
| APC Key 25 mk2 | none | RGB pads: palette color, brightness by channel. Others: 0/1 | 7-bit only |
| APC mini mk2 | none | As Key 25, with 64 pads. Others: 0/127 | 7-bit only |
| X-Touch Compact | none | Same as Generic until tested | Same as Generic |
| DDJ-FLX4 | none | Same as Generic until tested | Same as Generic |

### APC40 mk2 (from Akai's v1.2 spec)

Init, sent on every connect because the unit starts in Generic mode:

```
F0 47 7F 29 60 00 04 <mode> <major> <minor> <bugfix> F7
mode: 40 = Generic, 41 = Ableton, 42 = Alternate Ableton
```

- Shutdown: the same message with mode `40`.
- The device replies with a `61` SysEx holding its fader positions. Input handling must ignore SysEx; the frontend currently logs it as an unrecognized command.
- RGB pads: notes `00-27` (clips) and `52-56` (scenes). Velocity is an index into a fixed 128-color palette. Channel 1 (`90`) is solid; other channels are one-shot, pulse or blink.
- The spec has no brightness control and no true RGB. Dim by scaling the color before the nearest-color lookup.
- Track buttons `30-34` and `42` use channels 1-8 for tracks 1-8, so keep the bound channel. For `42`, 1 is yellow and 2-127 orange.
- Knobs: CC `10-17` (Device) and `30-37` (Track). Optional ring style on `18-1F` and `38-3F`: 1 single, 2 volume, 3 pan.

### APC Key 25 mk2 (from Akai's v1.1 spec)

- RGB pads are notes `00-27`, with the same 128 colors as the APC40. Channels 1-7 set brightness: 10, 25, 50, 65, 75, 90, 100%.
- Single-color buttons: always channel 1; 0 off, 2 blink, anything else on.
- True RGB is available by SysEx (`F0 47 7F 4E 24 ...`). Not needed for a first version.
- Its knobs are relative encoders, which the app doesn't support as inputs.

## Bugs to fix along the way

Found by reading the code against the specs; not reproduced on hardware.

1. **Hold sticks on MIDI channels 2-16.** `perform_action` only matches `"144,"` and `"128,"`, so releases on other channels are missed. Affects APC40 track buttons 2-8.
2. **Note-on with velocity 0 counts as a press.** It is a standard form of release, but `perform_action` treats every channel 1 note-on as `1.0`.
3. **APC40 knob rings overwrite each other.** 14-bit output for CC 16-23 also writes CC 48-55, which are the Track Knobs. Fixed by `uses_14_bit_cc`.
4. **Some APC40 Track Knobs can't be bound** once the matching Device Knob has moved, because the UI takes them for the 14-bit second byte. Same fix, on the input side.

Keep the saved binding keys (`"144, 5"`) unchanged so existing projects still load.

## To check on hardware

- [ ] Port names on your OS for all three controllers. The guesses depend on them.
- [ ] APC40: pad colors, button LEDs in Ableton mode, knob rings, and recovery after unplugging.
- [ ] X-Touch Compact: do button LEDs light with velocity 127? A search summary of Behringer's table says only 0/1/2 work, but the lights reportedly work today. If 127 fails, use 0/1.
- [ ] X-Touch Compact: motorized faders still follow, and don't fight your hand.
- [ ] DDJ-FLX4: do LEDs use 0/127, and do releases arrive as velocity 0? The 0/127 guess comes from Pioneer's DDJ-SB and SB3 lists; I haven't seen the FLX4's.
- [ ] APC mini mk2 (no hardware): its row comes from an open-source driver, not Akai's spec.

## Order of work

1. You: layers 1-5 as signatures, then `pnpm run proto:generate`.
2. Claude: bug fixes 1 and 2, which don't depend on the profiles.
3. Claude: Generic profile and output state. Test the X-Touch Compact here, before adding color.
4. Claude: APC40 mk2 profile with bug fixes 3 and 4, then the other models.
5. Claude: model selector UI, unit tests for each profile's bytes, and the MIDI copy in `README.md` and `web/index.html`.

## Sources

- [APC40 mk2 protocol v1.2](https://cdn.inmusicbrands.com/akai/attachments/apc40II/APC40Mk2_Communications_Protocol_v1.2.pdf) (full palette on pp. 18-22)
- [APC Key 25 mk2 protocol v1.1](https://cdn.inmusicbrands.com/akai/attachments/APC%20Key%2025%20mk2%20-%20Communication%20Protocol%20-%20v1.1.pdf)
- [APC mini mk2 open-source driver](https://www.npmjs.org/package/akai-apc-mini-mk2)
- [DDJ-SB3 MIDI list](https://www.pioneerdj.com/-/media/pioneerdj/software-info/controller/ddj-sb3/ddj-sb3_midi_message_list_e2.pdf)
