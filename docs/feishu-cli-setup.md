# 飞书 CLI 接入与授权指南

> 本文档已迁移到独立仓库维护，单一来源（SSOT）：
>
> **https://github.com/lin1304634714/larksuite-setup**
>
> 本地未接入飞书 CLI（`lark-cli` 缺失、未授权，或报 `openclaw context detected` 等上下文错误）时，停止归档流程，跳转到上述仓库按 README 完成接入与授权部署，通过验证清单后再回到本 Agent 的归档流程。

## 快速自检

```bash
lark-cli --version && agently-cli --version
```

任一失败即视为未接入，按上方仓库指南部署。

## 验证清单（摘要）

1. `npm run doctor:lark`报告 Base、字段、表单、工作流和云盘文件夹均可用；
2. 缺少资源时确认当前用户和租户后运行`npm run setup:lark`，再重复只读检查；
3. `agently-cli +me`返回已登录邮箱信息。

三项全部通过才算接入完成。详细安装、授权、Kimi Work openclaw 冲突修复（`lark-cli-local` 包装脚本）、Windows 编码注意事项、GitHub 连接代理方案与故障排查表，均见上方仓库。
