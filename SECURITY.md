# Security Policy

## Supported versions

Only the latest release and the live demo are supported with security fixes.

## Reporting a vulnerability

Please report security issues privately through [GitHub private vulnerability reporting](https://github.com/shunichi19990314-oss/openscq30-web/security/advisories/new) rather than a public issue. Include steps to reproduce and the potential impact; you should receive a response within a few days.

## Security notes

- OpenSCQ30 Web is a fully client-side static app: there is no backend, database, account system, or telemetry, and earbud settings never leave the browser.
- Bluetooth communication happens over Web Serial (RFCOMM) after an explicit user gesture and browser permission prompt.
- The packet parser treats device responses as untrusted input; reports about parser robustness are welcome.
