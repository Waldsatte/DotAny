<div align="center">

<img src="hub/src-tauri/icons/icon.png" alt="DotAny" width="84" />

# DotAny

适用于日常与专业文件的开源桌面套件。

[官网](https://dotany.app/zh-cn/) · [在线试玩](https://dotany.app/zh-cn/#formats) · [下载](https://github.com/Waldsatte/DotAny/releases) · [问题反馈](https://github.com/Waldsatte/DotAny/issues) · [English](README.md)

<br />

<img src=".github/readme/demo.webp" alt="DotAny 演示" width="800" />

<details>
<summary>界面预览（自动跟随 GitHub 浅色 / 深色主题）</summary>
<br />
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme/home-dark-zh.png" />
  <source media="(prefers-color-scheme: light)" srcset=".github/readme/home-light-zh.png" />
  <img src=".github/readme/home-light-zh.png" alt="DotAny 界面预览" width="800" />
</picture>
</details>

</div>

DotAny 是一款开源、免费的桌面工具套件，面向 Windows 与 macOS，将 13 款独立原生工具、统一中枢与 `dotany` 命令行/MCP 服务整合于同一安装包中，覆盖 80 余种常见格式（含扩展与专业格式共百余种），内置本地格式转换。

- **统一原生套件**：13 款独立工具与中枢共享同一套交互设计，内置四套明暗配色方案；支持在同一窗口内以标签页打开文件；无广告弹窗，无需注册账号
- **小巧轻快**：Windows 安装包约 71 MB（完整安装约 205 MB，支持按需单选安装），macOS 安装镜像约 79 MB，启动迅速
- **内置格式转换**：各工具另存为时可直接切换目标格式，也可通过中枢、系统右键菜单或 `dotany` 命令行批量离线转换
- **本地优先，支持内网模式**：免登录、无统计追踪、无云端上传。仅检查更新、中枢公告板、主动发送「联系我们」留言、Academic 按需下载排版组件/宏包/DOI 查询，以及 Text 粘贴网页图片时发起 HTTPS 请求；在「设置 › 系统」中开启**内网模式**后，全部工具及命令行均彻底断网运行
- **跨平台与多语言**：支持 macOS（Apple 芯片，macOS 13+，已签名并公证）与 64 位 Windows，内置 16 种界面语言

## 工具与支持格式

点击工具名可查看各模块的完整功能与技术文档（英文）。

| 工具 | 核心能力与内置格式转换 | 支持格式（含扩展格式） |
| :--- | :--- | :--- |
| [PDF](pdf/README.md) | 原位段落改字（自动嵌入子集字体）、200 DPI 不可逆涂黑脱敏、书签编辑、矩形与页码、表单与签名、区域高清截图、页面拖拽重排/合并拆页、两档压缩；可导出 Word（`.docx`）、PNG、JPG | pdf（可插入 jpg、png 页面） |
| [Text](text/README.md) | Word（`.docx`）排版、批注、修订追踪与表格边框底纹、ChemDraw 结构式转交 Molecule 编辑（Windows）、Markdown、代码与 JSON 大纲、500 MB+ 大日志实时追踪；可导出 PDF；`.doc`/`.rtf`/`.odt` 可转存 `.docx`/`.md`/`.txt` | txt、md、docx、doc、rtf、odt、json、yaml、toml、ini、xml、log、srt、vtt、ass、ssa、html、css、js、ts、py、java、c、cpp、go、rs、sh，及 nfo、diz、ans |
| [Image](image/README.md) | 广色域 ICC 色彩管理、JPG 零重压缩旋转、动图 GIF/WebP 裁剪与旋转、调色画笔与批注；多格式本地互转 | jpg、jpeg、png、webp、gif、svg、bmp、tiff、ico，及 tga、qoi、pbm、pgm、ppm、pnm、pam、farbfeld、pcx、iff/ilbm |
| [Sheets](sheets/README.md) | 单元格格式、图表、数据透视表、条件格式与批注，内置 75 个常用函数；支持筛选排序、分列去重、表格版本对比与 CSV 编码切换；可直开 SQLite / DBF / XLS（含 HTML 与 XML 导出表）/ ODS，并转换为 XLSX / CSV / TSV | xlsx、csv、tsv、xls、ods、xlsm，及 xlsb、fods、dbf、sqlite、sqlite3、db |
| [Slides](slides/README.md) | 幻灯片编辑、动画转场、多屏演讲者视图与激光笔；可导出原生尺寸 PDF 与最高 4K PNG，`.pptm` 可去宏另存 `.pptx` | pptx、ppsx、potx、pptm，及 ppsm、potm |
| [Video](video/README.md) | 调用系统原生解码播放、零重编码关键帧无损剪辑、改标题与封面、外挂字幕和片内字幕轨 | mp4、m4v、mkv、mov、webm、avi、wmv，及 srt、vtt、ass、ssa 字幕 |
| [Audio](audio/README.md) | 32 位浮点非破坏剪辑、BS.1770 响度均衡（-16 LUFS）、混响与淡入淡出、标签封面编辑；支持互转 MP3/FLAC/WAV/AIFF/OGG | mp3、flac、wav、aiff、aifc、ogg、oga、m4a，及 mod、xm、s3m、it、au、snd、voc |
| [Archive](archive/README.md) | 单趟流式解压与重组、ZIP/7z AES-256 加密、空格直览包内文件、拖出解压、乱码文件名切编码；只读包可转存 ZIP / TAR.GZ | zip、7z、tar、gz、rar，及 tar.bz2、tar.xz、tar.zst、bz2、xz、zst、lzh/lha、cpio、ar、deb、rpm |
| [Books](books/README.md) | 翻页与长卷阅读、按字频分片的思源宋体排版、固定字数页码、脚注弹窗、全文搜索与书签 | epub、fb2、fbz、cbz、cbt、cb7、djvu、djv、mobi、prc、azw3、txt |
| [3D](model/README.md) | 材质/白模/线框预览、点对点吸附测距、三轴剖切、动画回放、流形闭合与体积计算、最高 8K 透明背景出图；支持互转 GLB/OBJ/STL | glb、gltf、obj、stl、fbx、3mf，及 ply、off、vox、gcode、gco、nc |
| [Molecule](molecule/README.md) | 3D 卡通、球棍、空间填充与分子表面视图；生物组装体、NMR 多模型、配体结合位点与氢键、键长/键角/二面角测量、按残基选择、深度渐隐；ChemDraw 2D 浏览与化学结构式绘制（键、楔形键、环、电荷、反应箭头，实时计算分子式与精确质量），可存为 CDX/CDXML/MOL；支持互转 PDB/mmCIF/SDF/XYZ 并导出 PNG/SVG/PDF | pdb、cif、sdf、mol、mol2、xyz、cdxml、cdx，及 ent、pdbqt、mmcif、sd，均可为 .gz 压缩 |
| [Academic](academic/README.md) | LaTeX 与 Typst 源码和排版预览双向跳转；多文件论文的章节与图表大纲；BibTeX 与 biblatex 参考文献，支持 DOI 检索及本机 Zotero 文献引用；自动检测本机 TeX/Typst，未安装时首次启动按需下载内置排版组件（Windows 约 95 MB，macOS 约 135 MB）；可导出 PDF，LaTeX 另支持导出可编辑 Word（`.docx`） | tex、typ、bib，及 ltx |
| [Recorder](recorder/README.md) | 软件、整台电脑、麦克风可同时录制；每 10 ms 实时落盘防丢录（崩溃自动修复）、带备注的标记，转交 Audio 后可分轨调音量；导出 WAV/FLAC/MP3 | 录制为 16-bit WAV，导出 wav、flac、mp3 |
| [离线转换](shared/convert/README.md) | 通过中枢或系统右键菜单本地批量转换图片、音频、表格/数据库、文档、PDF 转图、3D 模型与压缩包，并实时预估输出大小 | 覆盖 7 大类本地批量互转 |
| [`dotany` 命令行与 MCP](cli/README.md) | 无窗口命令行工具与 stdio MCP 服务，调用各工具底层引擎完成结构化读取、页面渲染、格式转换与原位编辑 | 覆盖套件主要格式 |

部分旧式与专有格式为只读（`doc`、`rtf`、`odt`、`rar`、`xls`、`xlsm`、`pptm`、`m4a`、`avi`、`wmv` 等），多数可在另存为或转换器中直接转为可编辑的开放格式。

## 下载

- [DotAny.dmg](https://dotany.app/releases/latest/DotAny.dmg)（macOS 13 及以上，Apple 芯片；已签名并公证）
- [DotAny-Setup.exe](https://dotany.app/releases/latest/DotAny-Setup.exe)（Windows，64 位）
- [Microsoft Store](https://dotany.app/releases/store)（Windows，64 位；通过 Microsoft Store 更新）

历史版本归档于 [Releases](https://github.com/Waldsatte/DotAny/releases)。

<details>
<summary>安装程序对系统的改动</summary>

- **默认应用（Windows）**：安装程序为各工具注册其支持的文件类型，将其加入「打开方式」，并把其中多数类型的默认应用设为
  DotAny。`html`、`htm`、`ts`、`nc`、`db`、`mod`、`snd` 仅注册，不设为默认；代码、数据与排版源文件（`py`、`js`、`json`、`xml`、`tex`、`typ`、`bib`、`cdx` 等）仅在没有其他默认应用时归 DotAny；用户在 Windows 中手动选定的默认应用始终保留。卸载时恢复原先的默认应用。如需查看或修改，可在中枢「默认应用」页跳转至对应的 Windows 设置。macOS 上由中枢「默认应用」页直接设置。
- **字体（Windows）**：安装程序为当前用户注册 HarmonyOS Sans SC 及繁体中文、日文、韩文字体，供所有 DotAny 窗口共用，
  其他应用的字体列表中也会出现。卸载时一并移除。
- **登录时启动**：在 Windows 与 macOS 上，DotAny 均随登录在后台启动，不显示窗口。如需关闭，请在中枢设置中关闭
  「开机时自动启动 DotAny」（Windows）或「登录时打开 DotAny」（macOS）；macOS 亦可在「系统设置 › 通用 › 登录项」中关闭。
- **`dotany` 命令**：安装程序会将 `dotany.exe` 放入安装目录下的独立 `bin` 子目录，并仅将该目录加入当前用户的 `PATH`，
  卸载时一并移除。macOS 上位于 `DotAny.app/Contents/Helpers/dotany`。支持 MCP 的客户端可通过 `dotany mcp`
  以 stdio 方式连接。详见 [`cli/README.md`](cli/README.md)（英文）。
- **安装位置**：Windows 为 `%LOCALAPPDATA%\Programs\DotAny`，仅限当前用户，无需管理员权限；可选完整安装或仅安装所需工具，
  中枢必装。macOS 将 DMG 中的 DotAny 文件夹拖入「应用程序」即可；卸载时将该文件夹移入废纸篓。

</details>

<details>
<summary>联网行为与更新校验</summary>

- **更新**：中枢在你点击「检查更新」时查询新版本，此外每天至多自动查询一次。新版本在后台下载（可在设置中关闭「自动下载
  更新」），仅在你点击「更新」后安装。安装前，中枢先以内置公钥验证发布中 SHA-256 清单的签名，再以该清单核对下载文件。
  查询顺序为 `dotany.app`、GitHub，仅限 HTTPS，且拒绝降级。此机制不等同于 Windows 代码签名，首次运行时的 SmartScreen 提示仍会出现。
- **联系我们**：点击「发送」前不发送任何内容。发送时经 HTTPS 向 `dotany.app` 提交填写的内容、中枢版本、界面语言与系统类型
  （Windows 或 macOS）。
- **公告板**：中枢的「公告板」页面展示简短公告。公告列表在中枢运行期间每天至多经 HTTPS 从 `dotany.app/notices` 获取一次，
  打开该页面时也会获取；请求中不附带任何内容。点按公告上的表情或选择投票选项时，仅将这一选择发送至 `dotany.app`，
  不含任何可识别你或你的电脑的信息。你选过哪些只保存在本机。
- **DotAny Text**：粘贴来自网页的内容时，其中的图片经 HTTPS 按原地址取回一次并存入文档。除此之外不取回、不发送任何内容。
- **DotAny Academic**：未检测到本机 TeX/Typst 环境时，首次打开会从 `tex.dotany.app` 下载一次排版引擎与常用宏包；论文首次用到其他 LaTeX 宏包时再按需下载（请求中只含文件名）。Typst 文档引入外部包时，从 Typst 包仓库获取。仅在选择「查询文献」时将 DOI 发送至 `doi.org`；引用 Zotero 文献时仅与本机 Zotero 程序通信。
- **内网模式**：在中枢「设置 › 系统」中开启后对全部工具及 `dotany` 命令生效：上述对外请求均不再发起，进行中的下载随即停止。已下载并校验完毕的更新仍可安装。

</details>

<details>
<summary>校验下载文件</summary>

每个发布均附带 `SHA256SUMS.txt`、其签名及 `manifest.json`（版本号与安装包内各文件的 SHA-256）。计算下载文件的 SHA-256，
并与 `SHA256SUMS.txt` 中的对应行比对：

- PowerShell：`Get-FileHash .\DotAny-Setup.exe -Algorithm SHA256`
- macOS：`shasum -a 256 DotAny.dmg`

如需按中枢的方式校验 `SHA256SUMS.txt` 本身，可使用 [minisign](https://jedisct1.github.io/minisign/) 与中枢内置公钥
（`hub/src-tauri/src/update.rs` 中的 `TRUSTED_KEYS`）验证其签名：

```
minisign -Vm SHA256SUMS.txt -x SHA256SUMS.txt.sig -P RWRTNXn4HhYmDLLt259wSyXBPb3H1itR3a+ApiZcvVPp3uX3J00Rjkca
```

亦可通过 GitHub CLI 校验构建来源证明（Build Provenance）：

```
gh attestation verify DotAny-Setup.exe --repo Waldsatte/DotAny
```

</details>

## 从源码构建

各工具均为独立的 [Tauri 2](https://tauri.app) 应用，位于各自目录。构建需 [Node.js](https://nodejs.org) 与
[Rust](https://rustup.rs)（Windows 另需 MSVC 工具链）。构建单个工具，以 Text 为例：

```bash
git clone https://github.com/Waldsatte/DotAny.git
cd DotAny/text
npm ci
npx tauri build --no-bundle
```

产物为 `src-tauri/target/release/dotany-text.exe`，可原地运行。

<details>
<summary>构建全部工具、安装包与 macOS 版</summary>

各工具由 `src/` 中的前端页面（esbuild 打包）与 `src-tauri/` 中的 Rust 后端组成。任意当前稳定版 Rust 均可构建；发布流程通过
`RUST_TOOLCHAIN` 固定版本，并使用 Node 22。Windows 运行环境为 Microsoft Edge WebView2。

全部程序与安装包：在仓库根目录使用 Git Bash。`CARGO_TARGET_DIR` 为全部程序共用的 Cargo 输出目录，`DOTANY_BUILD` 为成品
的汇集目录，供安装包打包（见 [`.github/scripts/build-programs.sh`](.github/scripts/build-programs.sh)）：

```bash
export CARGO_TARGET_DIR=C:/build/target DOTANY_BUILD=C:/build/programs
bash .github/scripts/build-programs.sh windows
cargo build --release --manifest-path installer/src-tauri/Cargo.toml
mkdir -p "$DOTANY_BUILD/cargo-target-installer/release" out
cp "$CARGO_TARGET_DIR/release/dotany-setup.exe" "$DOTANY_BUILD/cargo-target-installer/release/"
"$CARGO_TARGET_DIR/release/dotany-pack.exe" --repo "$PWD" --out "$PWD/out"
```

以上与发布流程一致（[`.github/workflows/release.yml`](.github/workflows/release.yml)）。完成后 `out/` 中为
`DotAny-Setup.exe` 与 `manifest.json`。安装程序与打包工具的说明见 [`installer/README.md`](installer/README.md)。

macOS（Apple 芯片，需 Xcode 命令行工具、Node.js 与 Rust）：在各应用目录执行 `npm ci`，随后运行：

```bash
node shared/scripts/mac-release.mjs hub text image audio video pdf archive sheets slides books model molecule academic recorder
node shared/scripts/mac-release.mjs --package
```

完成后生成 `DotAny.dmg` 与 `DotAny-mac.zip`。签名与公证选项见 `shared/scripts/mac-release.mjs` 文件顶部注释。

单元测试位于源码文件内，通过 `cargo test` 运行。端到端测试及其样例文件不包含在本仓库中。

</details>

<details>
<summary>仓库结构</summary>

| 目录 | 内容 |
| :--- | :--- |
| `text/`、`image/`、`audio/`、`video/`、`pdf/`、`archive/`、`sheets/`、`slides/`、`books/`、`model/`（3D）、`molecule/`、`academic/`、`recorder/` | 各对应一款工具：`src/`（前端）、`src-tauri/`（Rust 后端）、`scripts/`（前端构建） |
| `hub/` | 中枢 DotAny：新建、最近打开、批量转换、工具安装与更新、默认应用 |
| `cli/` | `dotany`：命令行工具与 MCP 服务，调用各工具底层引擎读取、渲染、转换与编辑文件 |
| `installer/` | Windows 统一安装程序 `DotAny-Setup.exe`，以及打包工具 `dotany-pack` |
| `shared/` | 公共基础：`web/`（窗口外壳、组件、样式表、多语言词表）、`rust/`（`dotany-base`：原子保存、设置、最近文件、窗口）、公共读写模块（`picture/`、`sound/`、`sound-encode/`、`table/`、`unpack/`、`repack/`、`words/`、`office-lock/`）、`convert/`（批量转换库）、`fonts/`、`scripts/`（前端构建、许可声明、macOS 打包）、`upstream-licences/`、`starter/`（新工具模板） |
| `.github/` | 发布与检查工作流及构建脚本 |

各目录均附有面向开发者的 `README.md`（英文）。公共基础说明见 [`shared/README.md`](shared/README.md)（英文）。

</details>

## 开源致谢

基于 [Tauri](https://tauri.app) 构建，底层集成 CodeMirror、ProseMirror、PDF.js、lopdf、three.js、Indigo、OpenChemLib、Symphonia、calamine、libarchive、sevenz-rust2 等开源组件。完整许可协议见应用内「设置 › 关于 › 开源许可与字体协议」。

## 反馈与贡献

问题反馈与新格式需求请提交至 [Issues](https://github.com/Waldsatte/DotAny/issues)，代码贡献请提交
[Pull Requests](https://github.com/Waldsatte/DotAny/pulls)，贡献指南见 [CONTRIBUTING.md](.github/CONTRIBUTING.md)。
安全问题请通过 GitHub 私密漏洞报告或 contact@dotany.app 私下提交。

## 许可协议

采用 [MIT](LICENSE) 协议；其中 DotAny Books（`books/`）因集成 DjVu.js，采用 [GPL-3.0-or-later](books/LICENSE)。内置字体与第三方代码沿用各自协议，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
