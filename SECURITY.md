# Security and privacy

## Public repository policy

Do not commit:

- OAuth tokens, app secrets, cookies, confirmation tokens or signed download URLs;
- real Base/table/view/form/workflow IDs, Drive folder/file tokens or tenant-specific URLs;
- real order, invoice, acceptance, email or Base screenshots;
- personal email addresses, phone numbers, delivery addresses or organization-specific financial data;
- generated `.procurement-resources.json`, `.env.generated` or `.env` files.

Before publishing, run:

```bash
npm test
```

The automated check only covers tracked filenames and text patterns. Binary assets always require manual privacy review.

## Reporting

If a credential is committed, revoke or rotate it first, then remove it from the current tree and Git history. Deleting it in a later commit is not sufficient.
