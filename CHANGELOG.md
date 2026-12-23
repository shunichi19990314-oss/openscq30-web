# Changelog

All notable changes to OpenSCQ30 Web are documented here. Releases are published on [GitHub Releases](https://github.com/shunichi19990314-oss/openscq30-web/releases).

## [Unreleased]

- Fixed the capture sanitizer leaking serial numbers: the `01 01` state update (serial at body offset 16) was not redacted at all, and the `01 05` packet was redacted at the wrong offset (after 4 bytes instead of the 10 dual-firmware bytes), leaving the last 6 serial characters in the output and corrupting the firmware bytes. Sanitized captures now replace the full serial number in both packets (#7).

- Added a "Copy sanitized capture" button to the communication log: it copies only the tx/rx packets with the serial number, MAC addresses and device names redacted (direction marked with `# tx` / `# rx` comments), so a real-device capture can be pasted straight into a public issue (#7).

- Fixed packet IO error handling: a request whose write failed no longer leaves a stale response waiter that could consume the next request's response, and sends after close are rejected instead of being written to a closed connection.
- Added sanitized malformed-packet fixtures and a deterministic mutation sweep for the packet framing parser, covering truncated packets, bad checksums, implausible lengths, unknown commands, and trailing bytes (#7).
- Added a "Copy compatibility report" button on the device screen that copies a paste-ready report (app version, firmware, browser/OS) for the feedback issue, without serial numbers or MAC addresses (#8).
- Added a packet-capture sanitizer (`src/lib/captureSanitizer.ts`): re-encodes well-formed packets with the serial number, dual-connection MAC addresses and device names replaced by placeholders (checksums recomputed, so captures still parse), drops non-packet bytes, and parses log-style hex — so real-device captures can be shared publicly and turned into fixtures (#7).

## [1.1.0] - 2026-12-14

- Complete English documentation set: Render deployment guide and device protocol notes translated (thanks @Aaditya1305, #5), alongside the existing English hosting guide.
- README restructured English-first with badges, feature overview, and browser-support table; Japanese documentation retained below.
- Community health files added: CONTRIBUTING, CODE_OF_CONDUCT, SECURITY policy, issue and pull-request templates.
- Roadmap issues opened for additional device support and protocol test coverage.

## [1.0.0] - 2026-10-20

- Publish-ready release: port chooser restricted to supported devices, hardened packet parser, redesigned UI, PWA/offline support, JP/EN interface.
