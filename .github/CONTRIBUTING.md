# Contributing to DotAny

English | [简体中文](#参与贡献)

## Repository Scope & Merge Model

This repository contains everything needed to build DotAny: application source code, frontend build scripts, fonts, and
release workflows. Unit tests live alongside the Rust source and run with `cargo test`. End-to-end tests and their
sample fixtures are maintained outside this repository.

Because changes go through the private end-to-end test suite before release, pull requests are generally not merged
directly onto `main`. Accepted contributions are verified, integrated into the next release snapshot with attribution,
and the pull request is then closed with a reference to the release. The public Git history contains release snapshots
only.

## Before Submitting a Pull Request

- Build the tools you modified following the [README](../README.md#build-from-source), and run `cargo test` where
  applicable.
- Format modified JavaScript with Prettier 3.10.1 (`npx prettier@3.10.1 --write <files>`, configured in
  `.prettierrc.json`) and Rust with `cargo fmt` (configured in `rustfmt.toml`).
- Ensure the `Check` workflow passes (frontend builds and code formatting checks).
- Describe what changed and how you tested it. For bug fixes, attach a minimal sample file if you are able to share it.

## Scope Guidelines

Welcome contributions:
- Bug fixes, crashes, format compatibility fixes, and translation corrections.

Out of scope without prior discussion:
- Niche features or obscure formats that add heavy dependencies or maintenance overhead disproportionate to their use.
- Visual redesigns: colors, typography, spacing, and motion are shared across the entire suite.
- Dependencies whose license is incompatible with the target module.

For new features, new formats, or UI copy changes, please open an issue first to align on the design.

## License

Contributions are licensed under the license of the files they modify: MIT ([`LICENSE`](../LICENSE)), or
GPL-3.0-or-later inside `books/` ([`books/LICENSE`](../books/LICENSE)). Fonts and code from other projects under
`vendor/` keep their own licenses, listed in [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md).

## Security

Report security vulnerabilities privately via GitHub's private vulnerability reporting or contact@dotany.app rather than
opening a public issue.

---

# 参与贡献

[English](#contributing-to-dotany) | 简体中文

## 仓库范围与合入流程

本仓库包含构建 DotAny 所需的全部内容：源码、前端构建脚本、字体及发布工作流。Rust 单元测试位于源码内，可通过 `cargo test`
运行；驱动完整应用的端到端测试及样例文件保存在仓库之外。

所有改动需先通过端到端测试套件验证，因此 Pull Request 通常不会直接合并到 `main` 分支。被采纳的贡献会在验证后随下一版发布快照合入并注明致谢，随后关闭对应 PR 并附上版本链接。本仓库的公开提交历史仅保留版本快照。

## 提交 PR 前

- 参照 [README](../README.zh-CN.md#从源码构建) 本地构建所修改的模块，并运行对应的 `cargo test`。
- 使用 Prettier 3.10.1 格式化改动的 JavaScript 文件（`npx prettier@3.10.1 --write <文件>`，配置见 `.prettierrc.json`），使用 `cargo fmt` 格式化 Rust 代码（配置见 `rustfmt.toml`）。
- 确认 `Check` 工作流通过（前端构建与代码格式检查）。
- 在 PR 说明中写明改动内容与验证方式；修复文件解析或渲染问题时，如条件允许请附上最小复现样例。

## 贡献范围

欢迎提交：
- Bug 修复、崩溃排查、文件格式兼容修复、翻译勘误。

以下改动请勿直接提交 PR：
- 引入沉重依赖或维护成本过高的冷门格式与边缘功能。
- 界面视觉改版：全套工具共享同一套配色、字体、间距与动效规范。
- 许可协议与目标模块不兼容的第三方库。

如需新增功能、扩展格式或调整界面文案，请先提 Issue 沟通确认。

## 许可协议

您提交的代码将沿用所修改文件的许可协议：主体采用 MIT（[`LICENSE`](../LICENSE)），`books/` 目录采用 GPL-3.0-or-later（[`books/LICENSE`](../books/LICENSE)）。字体和 `vendor/` 下来自其他项目的代码沿用各自协议，见 [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md)。

## 安全漏洞

如发现安全问题，请通过 GitHub 私密漏洞报告或发送邮件至 contact@dotany.app 私下反馈，请勿在公开 Issue 中披露。
