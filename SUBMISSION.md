# Keepstack 素材检索与 CSV 导出

## 运行

在仓库根目录执行以下 PowerShell 命令。需要 uv 和 Python 3.10+。示例使用临时目录，保留现有素材库。

```powershell
uv venv --python 3.12
uv pip install -e '.[dev]'
$env:KEEPSTACK_AI_ENABLED = "false"
$env:KEEPSTACK_OCR_ENABLED = "false"
$env:KEEPSTACK_DATA_DIR = Join-Path $env:TEMP ("keepstack-demo-" + [guid]::NewGuid())
$env:KEEPSTACK_HOST = "127.0.0.1"
uv run --no-sync python -m pytest -q
uv run --no-sync python -m keepstack.seed_search
uv run --no-sync python -m keepstack
```

在同一终端运行以上命令。打开 http://127.0.0.1:8000 ，用本地演示账号 `admin` / `admin` 登录。更新 Python 代码后需重启服务。默认的 `python -m keepstack seed` 仍保留，专项演示无需先运行默认 seed。

## 验收步骤与实测结果

1. 选择 **Harbor Campaign** 集合，搜索 `harbor`。在 **Include all tags** 依次选择 `approved`、`campaign`，在 **Exclude any tag** 选择 `internal`。保持全部素材类型。
2. 结果共 45 条，三页依次为 20、20、5 条。多条素材的创建时间相同。最后一页点击 **Export CSV**，下载的 `assets.csv` 包含全部 45 条，UUID 顺序与三页合并结果一致。
3. 选择 `image` 后回到第一页，共 40 条。另 5 条为文档。切换创建时间排序或移除条件可重新查询。
4. 为一条匹配素材添加 `internal`，再次查询及导出时应排除它。清除排除条件即可找回该素材并删除标签。

在 Windows 独立 Python 3.12 环境安装开发依赖，pytest 实测 43 通过、2 跳过、3 条弃用警告。跳过项依赖本地视觉模型和 Tesseract。Chromium 实测了三页结果、下载顺序、图片筛选和带斜杠标签的增删。自动化测试另覆盖 205 条匹配记录、升降序、空结果、鉴权、特殊字符及编辑后的检索和导出。

专项脚本在空库生成 70 条素材，重复运行新增 0 条。它按文件内容去重，不会重置已修改的素材。如需恢复初始场景，使用新数据目录。

## 设计取舍和限制

- 列表与导出共用关键词、集合、素材类型和标签条件，仅查询 active 素材。包含标签按去重后的标签数匹配，排除任意命中项。沿用 FTS5，空白不限制关键词，纯标点返回空结果。
- 按创建时间和唯一 ID 排序。分页使用 LIMIT/OFFSET，结果一致性以数据未变化为前提。页面取消过期请求并隐藏语义搜索入口。
- CSV 仅导出清单。服务端流式输出 UTF-8 BOM，浏览器收到完整文件后以 Blob 下载。标签按名称排序，用竖线 `|` 分隔，标签本身含竖线时无法无歧义拆分。CSV 保留原始字段，处理不可信素材时建议将各列按文本导入。
- 未实现跨请求快照、异步导出或语义检索导出。未新增运行时依赖。
