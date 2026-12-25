# 修复 Pi 项目旧 hooks 目录警告

## 目标与依据

Pi 1.10.0 对存在 `.pi/hooks/` 的项目发出迁移警告。本仓库可复现。`packages/cli/src/configurators/pi.ts:63` 写入该目录，`packages/cli/src/templates/pi/extensions/trellis/index.ts.txt:1266` 从中执行规范注入脚本。只删除脚本会使规范注入失效。

## 需求与验收

1. 新建 Pi 项目和仓库自身均由 `.pi/extensions/trellis/hooks/` 提供脚本，启动 Pi 不再产生该警告，匹配路径的编辑仍触发规范注入。
2. 普通 `trellis update` 能升级未修改的 0.10.0 项目，无需额外参数。重复升级不产生额外改动，预演不删除文件或改写清单。
3. 保留用户修改、其他文件和跳过项。新脚本或扩展未就绪时不得移除旧依赖；保留旧目录时说明原因和处理方法。
4. 已手工迁移的项目可继续升级，不影响其他平台。

## 范围外

不修改 Pi 本体、不隐藏警告、不自动迁移第三方扩展、不发布软件包。
