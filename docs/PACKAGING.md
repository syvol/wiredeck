# Wiredeck 桌面端打包

## 从 GitHub Actions 下载测试包

进入 **Actions → Package → Run workflow**，选择分支后运行。在这次运行的 **Artifacts** 中按平台下载。

macOS 默认使用 `xcode-27`（macOS 27）。若排队超时，可重新打开 **Run workflow** 并选择 `macos-26`。两者都构建 ARM64 安装包。正式版标签使用 `xcode-27`。

| Artifact | 运行环境 | 安装包 |
| --- | --- | --- |
| `wiredeck-macos-arm64` | Apple 芯片 Mac | `.dmg`，打开后将 Wiredeck 拖到「应用程序」 |
| `wiredeck-windows-amd64` | Windows x64 | `-setup.exe` |
| `wiredeck-linux-amd64` | Linux x64 | `.deb` 和 `.AppImage` |
| `wiredeck-linux-arm64` | Linux ARM64 | `.deb` 和 `.AppImage` |

手动运行只上传测试包。若 `nsh.json` 版本是 `0.1.0`，第 42 次运行生成 `0.1.1-dev.42`。若版本已是 `0.2.0-dev.0`，则生成 `0.2.0-dev.42`。重跑沿用原编号。macOS 应用的短版本号只保留数字，构建号使用运行编号，DMG 文件名包含完整版本。

## 正式发布

1. 确认已配置 [macOS 签名与公证](#macos-签名与公证)，`nsh.json` 里的 `version` 是正式版本，且 `icon` 指向的图标已提交。AppImage 需要该文件。
2. 在对应提交上创建并推送同名版本标签。例如，版本为 `0.1.0` 时运行 `git tag v0.1.0` 和 `git push origin v0.1.0`。
3. [Package](../.github/workflows/package.yml) 校验标签，随后并行运行 [CI](../.github/workflows/ci.yml) 和四个平台的打包任务。只有全部成功且标签仍指向原提交时，才会上传六个安装包、四个更新归档、`latest.json` 和 `SHA256SUMS` 到草稿，然后公开发布并标记为 Latest。

已存在的同名 Release 不会被覆盖。若发布中断留下草稿，先检查并处理草稿再重跑。在 Linux 上下载全部文件后，可运行 `sha256sum -c SHA256SUMS` 校验。运行 AppImage 前可用 `chmod +x Wiredeck-*.AppImage` 恢复执行权限。

普通 PR 和非 `main` 分支推送只运行 CI，检查打包脚本、Rust 扩展和 TSX 应用。直接推送 `main` 不触发打包或发布。
[测试构建配置](../.github/ci-profile.toml) 只在 CI 检查任务中生效，降低依赖编译开销，同时保留断言和溢出检查。

## 应用内更新

Wiredeck 使用 [NSH 整包更新](https://nsh.dev/docs/app-updates/)。打包版默认在启动时静默检查一次，可以在 **全局设置 → 软件更新** 中关闭。也可通过 **Wiredeck → 检查更新** 手动检查。发现新版本时设置图标显示更新提示圆点。开发模式不发起检查。

用户主动下载，校验通过后可以选择重启安装或退出时安装。存在未保存的标签页或运行中的请求时，先保存并结束请求再立即重启。系统管理的安装目录和只读应用需要从对应的 GitHub Release 下载安装包。首次接入前的旧包需要手动升级一次。

正式版使用 `nsh.json` 的 `updater.github`，读取 [最新正式版清单](https://github.com/syvol/wiredeck/releases/latest/download/latest.json)。CI 用 `nsh update-manifest` 写入发布说明和固定版本的下载地址，逐项核对应用 ID、版本、平台、大小和 SHA-256。当前配置依赖 GitHub 仓库和 HTTPS，未配置独立的清单签名密钥。

| 平台 | 用于应用内更新的归档 |
| --- | --- |
| macOS ARM64 | `Wiredeck-<版本>-macos-aarch64.tar.gz` |
| Windows x64 | `Wiredeck-<版本>-windows-x86_64.zip` |
| Linux x64 | `Wiredeck-<版本>-linux-x86_64.tar.gz` |
| Linux ARM64 | `Wiredeck-<版本>-linux-aarch64.tar.gz` |

只有正式版构建会保留这些归档。发布后请保留归档和清单，以免已安装的应用无法下载对应版本。

## macOS 签名与公证

在 [Wiredeck 的 Actions 设置](https://github.com/syvol/wiredeck/settings/secrets/actions) 中配置与 Beacon 同名的一个仓库变量和五个仓库密钥。

| 类型 | 名称 | 内容 |
| --- | --- | --- |
| Variable | `APPLE_SIGNING_IDENTITY` | 钥匙串中完整的 Developer ID Application 证书名称，包含末尾括号中的团队 ID |
| Secrets | `APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD` | Base64 编码的 P12 文件（含证书和私钥）及导出密码 |
| Secrets | `APPLE_ID`、`APPLE_PASSWORD`、`APPLE_TEAM_ID` | Apple 账号、App 专用密码、与证书一致的团队 ID |

推送正式版标签时，六项都必须配置。手动运行时，只有六项全部留空才使用临时签名（ad hoc）并跳过公证。配置不完整时，打包任务会在构建前停止，并列出缺少的配置名。

首次配置后，建议先手动运行一次 Package。macOS 任务会验证公证账号和证书，签名并检查应用与 DMG，随后将 DMG 提交给 Apple。查询失败时最多重试两次，沿用同一个申请 ID。只有 Apple 返回 `Accepted` 且公证票据附加、验证成功后才上传产物。

正式版还会为更新归档中的 `Wiredeck.app` 附加并验证公证票据，重新压缩后再生成更新清单和校验和。

## 本机打包

使用 Python 3.11+、Rust 和 [NSH](https://nsh.dev/docs/installation/)。CI 使用 Python 3.12、Rust 1.100.0，NSH 版本从 `ext/wiredeck-native/Cargo.lock` 的 `nsh-core` 读取。每个平台在对应架构的主机上构建。

- macOS 需要 Xcode 命令行工具。本地默认使用临时签名，可设置 `APPLE_SIGNING_IDENTITY` 使用钥匙串中的证书签名。本地打包命令不会自动提交公证。
- Windows 需要 Visual Studio C++ 构建工具、Windows SDK、LLVM、NASM 和 Inno Setup 6。脚本会检查是否生成了安装程序。
- Linux 参见 [CI 依赖清单](../.github/actions/setup/action.yml)，另需 `dpkg-deb` 和 [appimagetool 1.9.1](https://github.com/AppImage/appimagetool/releases/tag/1.9.1)。把工具放在 PATH 中或设置 `NSH_APPIMAGETOOL`。DEB 声明的运行依赖为 `libgtk-4-1` 和 `libwebkitgtk-6.0-4`，AppImage 也需要系统提供 GTK 4。

在仓库根目录执行以下命令，默认输出到 `target/packages/`。可用 `--out` 指定其他目录。

```sh
python3 -B -m unittest discover -s scripts/tests -v
python3 scripts/package.py build
python3 scripts/package.py build --version 0.1.1-dev.42 --build 42
```
