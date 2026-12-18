# Security Policy

## Supported Versions

Security fixes are applied to the latest 1.3.x release of DotAny.

| Version | Supported |
| :--- | :--- |
| 1.3.x (latest) | Yes |
| < 1.3 | No |

## Reporting a Vulnerability

Please do **not** report security vulnerabilities through public GitHub Issues or Discussions.

Instead, report them privately using either of the following channels:

- **GitHub Private Vulnerability Reporting**: [Submit a private advisory](https://github.com/Waldsatte/DotAny/security/advisories/new)
- **Email**: contact@dotany.app

When reporting, please include:

- The affected DotAny tool and version (e.g., `DotAny PDF 1.3.3`)
- Operating system and version (Windows or macOS)
- Steps to reproduce or a minimal sample file that triggers the issue

## Verification of Releases

Every official release publishes `SHA256SUMS.txt` alongside its Ed25519 minisign signature (`SHA256SUMS.txt.sig`) and GitHub Actions build provenance attestations. See the root [README](README.md) for verification instructions and the built-in public key.
