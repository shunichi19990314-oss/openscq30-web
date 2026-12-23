# Soundcore P30i (A3959) protocol notes

[日本語](protocol.md)

These notes describe how the web port uses the protocol implemented in upstream [OpenSCQ30](https://github.com/Oppzippy/OpenSCQ30). See `lib/src/devices/soundcore/a3959.rs` and `a3959/` for the model-specific code, and `lib/src/devices/soundcore/common/` for the shared code.

## 1. Transport

The earbuds use Bluetooth Classic **RFCOMM**. The service UUID varies by model. The upstream client uses these constants to look for a match.

```
VENDOR_RFCOMM_UUID       = 0cf12d31-fac3-4553-bd80-d6832e700000
VENDOR_RFCOMM_UUID_MASK  = ffffffff-ffff-ffff-ffff-fffffff00000
RFCOMM_UUID (標準 SPP)   = 00001101-0000-1000-8000-00805f9b34fb
```

`RfcommServiceSelectionStrategy::Dynamic` prefers a vendor UUID that matches the mask and falls back to standard SPP. The A3116 (Motion+) uses `0cf12d31-fac3-4553-bd80-d6832e7b3116`. The low 20 bits appear to encode the model, which suggests `...d6832e7b3959` for the A3959.

The browser accesses RFCOMM through the **Web Serial API**.

```js
const uuids = ["0cf12d31-fac3-4553-bd80-d6832e7b3959"]; // 対応機種のサービスのみ
const port = await navigator.serial.requestPort({
  // filters が選択ダイアログに「出すもの」を決める
  filters: uuids.map((bluetoothServiceClassId) => ({ bluetoothServiceClassId })),
  // 非標準 UUID は allowlist に入れないとそもそも候補にならない
  allowedBluetoothServiceClassIds: uuids,
});
await port.open({ baudRate: 9600 }); // RFCOMM では baudRate は無視される
```

Pass the same UUIDs to `filters` and `allowedBluetoothServiceClassIds`. The filter controls which devices appear in the picker. The allowlist lets nonstandard Bluetooth services appear at all. Wildcards are unavailable, so the app uses the inferred vendor UUID, any UUIDs the user adds, and standard SPP if the user opts in. RFCOMM ignores the baud rate.

## 2. Packet format

```
+----------------+---------+----------+--------+----------+
| direction (5B) | cmd (2B)| length(2)| body   |checksum  |
+----------------+---------+----------+--------+----------+
  outbound: 08 ee 00 00 00
  inbound : 09 ff 00 00 01
```

- `length` is little-endian and includes the entire packet, from the direction bytes through the checksum.
- `checksum` is the wrapping 8-bit sum of all preceding bytes. A3959 uses `ChecksumKind::Suffix`.
- Reads can contain partial packets or several concatenated packets. The parser discards the buffer to resynchronize if parsing fails.

An ACK uses the same command, an empty body, and the reverse direction. Sends are retried up to three times, with a wait of `500ms × attempt`.

Example state request:

```
08 ee 00 00 00 01 01 0a 00 02
```

## 3. Commands (A3959)

### Outbound (app to earbuds)

| Command | Name | Body |
| --- | --- | --- |
| `01 01` | RequestState | Empty |
| `06 81` | SetSoundModes | 7 sound-mode bytes (see below) |
| `02 83` | SetEqualizerWithDrc | 12 bytes of EQ settings and 10 bytes after DRC |
| `04 81` | SetButtonAction | `[side, button id, action byte]` |
| `04 82` | ResetButtonsToDefault | Empty |
| `04 83` | SetButtonEnabled | `[side, button id, enabled]` (unused on A3959) |
| `04 84` | SetAllButtons | All buttons (unsupported on A3959) |
| `06 82` | SetAmbientSoundModeCycle | `[bit flags]` |
| `01 86` | SetAutoPowerOff | `[enabled, duration index]` |
| `01 83` | SetTouchTone | `[bool]` |
| `01 87` | SetGamingMode | `[bool]` |
| `02 86` | SetSurroundSound | `[bool]` |
| `10 82` | SetLowBatteryPrompt | `[bool]` |
| `0b 01` | RequestDualConnectionsDevices | Empty (multiple responses) |
| `0b 81` / `0b 82` / `0b 83` | Disconnect / connect / forget a dual-connection device | `[6-byte MAC]` |
| `0b 84` | SetDualConnectionsEnabled | `[bool]` |

### Inbound (earbuds to app)

| Command | Name | Body |
| --- | --- | --- |
| `01 01` | State update | 91 bytes (see below) |
| `01 02` | TWS state | `[host device, connected]` |
| `01 03` | Battery level | `[left, right]` (may have 2 unknown trailing bytes) |
| `01 04` | Charging state | `[left, right]` |
| `01 05` | Serial number and firmware | `[fw left 5B][fw right 5B][serial 16B]` |
| `01 11` | Gaming mode | `[bool]` |
| `06 01` | Sound mode update | 7 sound-mode bytes |
| `0b 01` | Dual-connection device list | `[total, index, ...devices]` |

## 4. State update packet (91 bytes)

| Offset | Length | Field |
| --- | --- | --- |
| 0 | 1 | Host device (0 left, 1 right) |
| 1 | 1 | TWS connection (bool) |
| 2 | 2 | Battery levels (left, right). `255` indicates a disconnected earbud. |
| 4 | 2 | Charging state (left, right) |
| 6 | 10 | Firmware (5 bytes per side, ASCII such as `"01.64"`). All `0` or all `255` indicates missing data. |
| 16 | 16 | Serial number (ASCII letters and digits) |
| 32 | 2 | EQ preset ID (little-endian). `0xfefe` is custom. |
| 34 | 10 | 10 EQ bands. The byte value is dB × 10 + 120. A leading `0xff` indicates no channel. |
| 44 | 10 | Unknown |
| 54 | 1 | Unknown |
| 55 | 8 | Button configuration, one byte per button. Low nibble when TWS is connected, high nibble otherwise. |
| 63 | 1 | Mode cycle flags (bit 0 ANC, bit 1 transparency, bit 2 normal) |
| 64 | 7 | Sound modes (see below) |
| 71 | 1 | Unknown |
| 72 | 1 | Touch tone (bool) |
| 73 | 1 | Dual connection enabled (bool) |
| 74 | 1 | Surround sound (bool) |
| 75 | 2 | Auto power-off (enabled, duration index). Indices 0, 1, 2, 3 represent 10, 20, 30, 60 minutes. |
| 77 | 1 | Low battery prompt (bool) |
| 78 | 1 | Gaming mode (bool). Supported from firmware 01.60. |
| 79 | 12 | Unknown |

### Sound mode bytes

| Index | Contents |
| --- | --- |
| 0 | Ambient mode (0 ANC, 1 transparency, 2 normal) |
| 1 | `(manual ANC << 4) \| adaptive ANC` (both 1–5) |
| 2 | Repeated ambient mode (ignored) |
| 3 | ANC mode (0 manual, 1 adaptive, 2 multi-scene) |
| 4 | Wind noise (bit 0 reduction enabled, bit 1 detected) |
| 5 | Adaptive ANC sensitivity (0–10 and observed value 255) |
| 6 | Multi-scene ANC (0 transport, 1 outdoor, 2 indoor) |

### Sound mode transitions

The earbuds expect the state transitions used by the official app. The upstream client represents field dependencies as a tree and uses breadth-first search to find intermediate states that change one field at a time. It sends `06 81` for each step.

```
ambientSoundMode                       (root)
└─ noiseCancelingMode                  ambient == NoiseCanceling のときのみ変更可
   ├─ adaptiveNoiseCanceling           ncMode == Adaptive のときのみ
   ├─ manualNoiseCanceling             ncMode == Manual のときのみ
   └─ multiSceneAnc                    ncMode == MultiScene のときのみ
windNoise                              ambient ∈ {NoiseCanceling, Transparency} のときのみ
sensitivityLevel                       (root)
```

`noiseCancelingMode` can change only in the `NoiseCanceling` ambient mode. Each of its child settings can change only when its respective manual, adaptive or multi-scene mode is active. `windNoise` can change in noise cancelling or transparency mode. `ambientSoundMode` and `sensitivityLevel` have no prerequisites.

To change `multiSceneAnc` while retaining manual ANC, send three updates. Set `ncMode=multiScene`, apply the new `multiSceneAnc` value, then restore `ncMode=manual`. See `src/lib/migration.ts` and `src/devices/a3959/soundModes.ts`.

## 5. Button configuration

The A3959 `BUTTON_CONFIGURATION_SETTINGS` parses taps in this order. Left and right single tap, left and right double tap, left and right triple tap, then left and right long press. The button IDs are 2, 0, 5, and 1, respectively.

There is no separate enabled flag (`EnabledFlagKind::None`). Action `0xf` disables the button. The low nibble is used while TWS is connected and the high nibble otherwise. The `SetButtonAction` body is `[side (0 left, 1 right), button id, action byte]`.

| Action ID | Action |
| --- | --- |
| 0 | Volume up |
| 1 | Volume down |
| 2 | Previous track |
| 3 | Next track |
| 4 | Cycle ambient sound mode |
| 5 | Voice assistant |
| 6 | Play or pause |
| 9 | Gaming mode (unavailable in the A3959 picker) |
| `0xf` | Disabled |

For example, send `[0, 2, 0xf0]` to assign volume up to a left single tap when TWS is connected and keep its disabled state otherwise.

## 6. Equalizer and DRC

- The UI exposes the first eight of ten bands (100, 200, 400, 800, 1600, 3200, 6400, and 12800 Hz).
- Values range from -120 to 134 in tenths of a dB, or -12.0 to +13.4 dB.
- Preset IDs run from 0 to 21. The custom ID is `0xfefe`.
- Bands 9 and 10 use the preset values (usually `0` and `-120`). Editing the first eight bands uses `[0, 0]` for bands 9 and 10.
- The `02 83` body contains 12 bytes of raw values followed by 10 bytes after applying DRC.

`applyDrc` in `src/lib/structures/equalizer.ts` uses an 8×8 coefficient matrix. `tests/equalizer.test.ts` uses the upstream `it_matches_expected_drc_values` test vector from `volume_adjustments.rs`.

Custom profiles use the same JSON import and export format as the desktop app.

```json
[{ "name": "My EQ", "volumeAdjustments": [-6, 6, 2.3, 12, 2.2, -12, -0.4, 1.6] }]
```

## 7. Dual connection (multipoint)

- `0b 01` returns `[total packets, current index, ...devices]` over multiple packets. Collection stops after 20 packets or if no packet arrives for two seconds.
- Each device entry contains its length byte, connection flag, 6-byte MAC and a zero-padded name of up to 32 bytes. The length includes the length byte itself, so the name length is `length - 8`.
- Connect with `0b 82` or disconnect with `0b 81` and the device MAC. The app does not wait for a response. Up to two devices can be connected at once.
- Use `0b 83` to forget a device.

## 8. Capturing a device log

Open the app's **Communication Log** to inspect sent and received packets in hex. If the app fails to connect to an unfamiliar firmware version, capture the hex, especially the `01 01` response, when preparing an upstream issue. Upstream also provides `docs/capture-bluetooth-logs.md` and a Wireshark plugin.

Before posting a capture publicly, sanitize it: the `01 01` state update and the `01 05` packet contain your serial number, and the `0b xx` dual-connection packets contain MAC addresses and device names. `sanitizeCapture` in `src/lib/captureSanitizer.ts` re-encodes each well-formed packet with those fields replaced by placeholders (and a fresh checksum, so it still parses), drops any bytes that are not part of a packet, and `parseHexCapture` accepts the hex shapes logs produce. Sanitized captures can also be turned into parser fixtures under `tests/fixtures/`.
