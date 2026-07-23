# 采购归档 Base 快速配置

## 资源定位

- 默认 Base 标题：`采购归档管理中心`
- 默认数据表：`采购记录`
- 默认表单：`发起采购`
- 默认工作流：`新采购自动归整并提醒负责人`
- 默认云盘文件夹：`发票归档`、`验收单`

真实 Base、table、form、workflow、文件夹和模板 token 只允许出现在本地`.procurement-resources.json`、`.env.generated`或用户环境变量中，不得提交到 Git。仓库中的`resources/procurement.manifest.json`是无 ID 的声明式资源定义。

## 快速 schema 检查

首次克隆或环境切换时运行只读检查：

```powershell
npm run doctor:lark
```

确认需要在当前登录用户的飞书空间创建缺失资源后，再显式运行：

```powershell
npm run setup:lark
```

脚本遇到权限不足、多个同名资源或字段类型冲突时必须停止；不得把“无权访问”当作“不存在”并创建重复资源。每次实际归档仍须使用本地资源映射读取实时 schema。

## 可写字段

| 字段 | 类型/选项 |
| --- | --- |
| 采购主题、采购物品、型号规格 | text |
| 数量 | integer number |
| 单价、实付金额、运费 | CNY number |
| 供应商/平台、订单号、采购批次 | text |
| 购买链接、参考购买链接 | URL text |
| 下单日期、期望到货日、收货日期 | datetime |
| 采购状态 | 待购买 / 已购买 / 已完成 / 已取消 |
| 发票状态 | 未申请 / 待开票 / 已上传 / 无需发票 / 异常 |
| 收货确认 | checkbox boolean |
| 发票号码、备注、所属项目、申请原因 | text |
| 发票金额 | CNY number |
| 开票日期 | datetime |
| 紧急程度 | 普通 / 紧急 |
| 核销批次 | select；具体批次命名规则见 AGENTS.md 第 11 节 |
| 购买负责人 | user array；不知道 open_id 时不要猜 |
| 发票附件 | attachment；只能用专用附件命令 |

## 只读字段

不要写入：`采购编号`、`创建人`、`创建时间`、`最后更新`、`归档月份`、`资料完整性`。

## 关键查询模板

订单号筛选文件：

```json
{"logic":"and","conditions":[["订单号","==","<ORDER_NUMBER>"]]}
```

精确订单查询至少投影：`采购编号`、`采购主题`、`采购物品`、`型号规格`、`订单号`、`实付金额`、`采购状态`、`发票状态`。

占位记录搜索：

```powershell
lark-cli base +record-search --base-token <base> --table-id <table> --keyword <model-or-brand> --search-field "采购主题" --search-field "采购物品" --search-field "型号规格" --search-field "备注" --limit 20 --as user
```

先按型号搜索；无结果再按品牌/店铺搜索，并加入`供应商/平台`。
