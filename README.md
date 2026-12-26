# VAT Verify

A Shopify app that lets B2B buyers enter their VAT number at checkout, checks it against the EU VIES registry, and saves it on the order for the merchant.

Built with Gadget.dev, a Checkout UI extension (Preact) and the Shopify Admin GraphQL API.

## What it does

1. **At checkout**, the buyer enters a VAT number and clicks **Validate**.
2. The extension normalizes the number (`BE 0123.456.789` → `BE0123456789`) and first checks its format and check digits offline with [jsvat](https://github.com/se-panfilov/jsvat) (for example mod 97 for Belgium, mod 11 for the Netherlands). Typos are rejected instantly, without an API call, even when VIES is down.
3. Numbers that pass are checked with the VIES registry through [vatcomply.com](https://www.vatcomply.com). The offline check only proves a number is well-formed; VIES decides whether it is registered.
4. The result decides what happens next:

| Result | What the buyer sees | Checkout | Saved on the order |
|---|---|---|---|
| Valid | Success message, with the company name when VIES returns one | Continues | `vat_number`, `vat_status = verified` |
| Wrong format or check digits (typo) | Instant error on the field, no API call | Blocked until fixed or removed | Nothing |
| Invalid (not registered in VIES) | Error on the field | Blocked until fixed or removed | Nothing |
| Registry unavailable, timeout, or non-EU number (GB, CH, NO…) | "Saved for review" notice | Continues | `vat_number`, `vat_status = unverified` |
| Number typed but not validated | Asked to click Validate | Blocked | Nothing |
| Field left empty | Nothing | Continues | Nothing |

5. **In Shopify Admin**, both fields are pinned on the order page, so the merchant sees the VAT number and whether it still needs a manual check.

A VIES outage never stops a sale: numbers that cannot be checked go through flagged as `unverified` instead of blocking the buyer.

## How it works

- `extensions/vat-verification/src/Checkout.jsx`: the checkout block. It validates the number, blocks progress with `useBuyerJourneyIntercept` when needed, and writes the cart metafields `$app:vat-verify.vat_number` and `$app:vat-verify.vat_status`. It restores a saved number after a page reload and ignores late responses if the buyer edits the number while a check is running.
- `api/utils/pinVatOrderMetafieldDefinition.ts`: on install and reinstall, creates the matching **order** metafield definitions with `cartToOrderCopyable`, so Shopify copies the cart values onto the order, and pins them in the admin.
- `extensions/vat-verification/locales/`: English and French translations.

## Requirements

- **Shopify Plus** to show the block on the checkout steps and to block progress.
- **Network access** approved for the app in the Partner Dashboard (the extension calls the VIES API).
- **Block progress** allowed by the merchant in the checkout editor (*Checkout behavior* settings).
- Stores that installed an earlier version must **reinstall** the app once to get the `vat_status` order field.

## Limitations

- VIES covers the 27 EU member states and Northern Ireland (`XI`). UK, Swiss and Norwegian numbers get the offline format check, then are saved as `unverified` for a manual check. Other countries are saved as `unverified` without a local check.
- The app records and verifies the number. It does not change taxes itself; see [Reverse charge](#reverse-charge).
- The check runs in the buyer's browser. Treat `verified` as a convenience for the merchant, not as proof for tax purposes.

## Reverse charge

For the EU/UK reverse charge tax exemption, use Shopify's native **Company VAT number** field (Settings → Checkout), available to stores that use Shopify Tax in the EU or UK. Shopify validates the number, removes VAT on eligible cross-border orders and adds the reverse charge note to the VAT invoice.

This app does not duplicate that logic, because applying tax exemptions correctly depends on fulfillment location, destination and Shopify Tax settings. It complements it with:

- an instant format and check-digit check that catches typos before any registry call;
- a manual-review path when VIES is unavailable, instead of blocking the sale;
- a `verified` / `unverified` status pinned on every order as an audit trail;
- format checks for UK, Swiss and Norwegian numbers.

## Development

```bash
yarn shopify:dev                 # run against the development store
yarn shopify:deploy:production   # deploy the extension and app config
```

## Stack

TypeScript · Gadget.dev · jsvat · Shopify Checkout UI extensions (Preact, `api_version 2026-04`) · Shopify Admin GraphQL API · VIES via vatcomply.com
