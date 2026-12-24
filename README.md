# 可视化点位编辑器 (Visual Point Editor)

面向建筑智能化点位数据初始化与校对工作的本地桌面工具：把点位数据（X / Y 坐标、朝向、位置 ID）与楼层平面底图叠加编辑，校对完成后写回 CSV / 平台导入表（XLSX），以图形化操作替代坐标推算与反复试错。

当前版本：**v1.98**。桌面外壳基于 Windows WebView2 与本地 Node HTTP 服务，界面与业务逻辑集中在 `index.html`、`launcher.js`。

## 主要功能

1. **点位数据导入**：支持标准 8 列 CSV 文件，以及平台导入表（`.xlsx`，含三方设备表、监控模板）；格式异常或部分行未载入时列出完整性问题。
2. **楼层模式与底图导入**：按楼层逐层导入平面图，园区类无楼层项目可切换总平面模式；支持删除、替换、按楼栋隔离底图。
3. **可视化编辑**：拖动圆点调整点位位置、拖动箭头调整朝向；右侧属性栏可编辑平台位置 ID、X/Y、方向；按住 `Shift` 按 45° 吸附。
4. **底图核对（可选）**：导入空间数据集 JSON 作为参考底图；空间块对齐后点位移动到其他房间时，平台位置 ID 会按新房间自动更新。
5. **楼层 / 楼栋识别**：表格楼层列优先，其次从设备名称识别；识别不了的设备集中放入「未识别楼层」大纲，可手动指定；多楼栋按「楼栋」列分组。
6. **保存数据**：按 `Ctrl+S` 或点击主按钮直接写回原 CSV / XLSX（坐标、方向、位置 ID、楼层）。
7. **保存项目 / 另存数据**：保存完整 JSON 工程（点位、图纸、空间数据集、对齐量与视图），或另存为副本继续编辑。
8. **坐标精度**：坐标保留 3 位小数。
9. **快速查找**：`Ctrl+F` 按名称 / 编号 / 房间号 / 位置 ID 搜索点位与空间房间。
10. **跟随源文件刷新**：外部修改导入文件后自动重新载入，底图、视图与坐标校准保留。
11. **共享目录自动更新（可选）**：配置 `update-source.txt` 后可从指定共享目录检查、校验并替换新版本；未配置时不影响本地使用。

## 目录结构

| 路径 | 说明 |
|---|---|
| `index.html` | 编辑器界面与核心业务逻辑 |
| `launcher.js` | 本地 Node 服务、窗口启动、文件会话与更新逻辑 |
| `src/legacy/`、`src/native/` | C# 桌面启动器（legacy 与 WebView2 原生外壳） |
| `src/tools/` | 图标生成等辅助工具 |
| `scripts/` | 更新清单生成、界面审计脚本 |
| `tests/` | Node 回归测试与 fixtures |
| `assets/templates/` | 标准 XY 数据导入模板（CSV / XLSX） |
| `build/` | Windows 构建脚本 |
| `启动编辑器.bat` / `多开窗口.bat` | 一键启动 / 多开窗口脚本 |

## 运行

- 需要 Windows 10+ 与 .NET Framework 4.x（`csc.exe`），或 Node.js 22+。
- 双击 `启动编辑器.bat`：缺少 `可视化点位编辑器.exe` 时自动调用 `build/build_native_windows.bat` 编译原生外壳；编译失败时回退到 `node launcher.js`。
- 原生外壳编译依赖 WebView2 SDK：从 Microsoft 官方 NuGet 包 `Microsoft.Web.WebView2` 解压到 `vendor/webview2`，或设置环境变量 `WEBVIEW2_SDK` 指向 SDK 根目录。仓库不包含第三方 SDK 二进制。
- 也可以直接运行：`node launcher.js`。

## 测试

各测试文件可单独用 Node 执行，例如：

```powershell
node tests/tile-memory.test.js
node tests/space-dataset-2.test.js
```

## 构建

```powershell
build\build_windows.bat          # 旧版轻量启动器
build\build_native_windows.bat   # WebView2 原生外壳（需 WebView2 SDK）
```

## 说明

- 本仓库为脱敏后的代码版本：不含演示 / 客户数据、内部任务记录、历史发布包与第三方 SDK 二进制。
- 界面注释中的项目名与示例文件名已替换为通用占位。
