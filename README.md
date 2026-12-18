# ITC Guard: GSTR-2B reconciliation that protects input tax credit

## What it is

ITC Guard is a web app that reconciles a business's **GSTR-2B** (the GST portal's JSON download) against its **purchase register** (Excel or CSV) and shows how much input tax credit is safe to claim, how much is at risk, and what to do about each invoice.

## Who it is for

- **CA firms and GST practitioners** who reconcile many clients every month.
- **Finance and accounts teams** of GST-registered businesses.
- **Bookkeepers** who chase suppliers for missing or wrong invoices.

It is not for people filing personal income tax, and it does not file GST returns.

## What you get

- every invoice matched, with a plain-English reason for each result;
- the rupees of **ITC claimable, ITC at risk and credit-note reversals**;
- **deadline alerts**: Section 16(4) cut-off and the 180-day payment rule (Rule 37);
- **IMS advice** for every document the supplier reported: accept or keep pending, and why;
- a **ready-to-send message per supplier**, with follow-up tracking;
- a **client-ready Excel report** with 7 sheets.

**Watch the demo (1 min 43 s):** [docs/demo.mp4](docs/demo.mp4)

## Why it matches better than a VLOOKUP

| Real-world problem | What ITC Guard does |
| --- | --- |
| `INV/24-25/0042` in 2B vs `INV-42` in books | Ignores separators, case, leading zeros and financial-year tags in any position |
| `PPC/7781` vs `PPC/7718` (typo, swapped digits) | Edit distance with transpositions; trusted only when the money also agrees ("Probable match") |
| Same invoice, wrong supplier GSTIN in books | Finds it across GSTINs and explains the checksum error |
| Supplier charged IGST, books have CGST+SGST | Separate "Tax head mismatch", because ITC under the wrong head is not allowed |
| Invoice reported by the supplier next month | Searches neighbouring months' GSTR-2B and books ("Other period") |
| Multi-line invoices (one row per item) | Sums the lines into one document |
| Same bill booked twice | "Duplicate in books", never counted as extra ITC |
| B2BA / CDNRA amendments | The amendment replaces the original |
| ITC marked "not available" in 2B (POS rule etc.) | Flags it and moves it out of claimable credit |
| Credit notes | Matched separately; unbooked ones show as a required reversal |

Each result has a confidence score, a side-by-side comparison and its reasons. A random-data test checks that **no document is ever lost or used twice**.

## Product

- **Multi-client workspace**: a client card per GSTIN shows ITC at risk, documents needing action and match rate.
- **Uploads that don't fail on one bad row**: the header row is found automatically under title rows, columns are mapped from Tally, Zoho, Busy or ERP names, and bad rows are listed with row numbers.
- **Review workflow**: mark items resolved or ignored and add notes. Notes **carry over** when the client sends a corrected register and you re-run.
- **Sample client** included: one click shows a full reconciliation with 11 kinds of real problems.
- **Plans**: Free gives 2 client GSTINs with every feature. Pro is ₹4,999 a year for unlimited clients, paid through Razorpay, with renewal opening 30 days before expiry.
- **Accounts and security**: email verification, password reset, refresh-token rotation with theft detection, lockout, rate limits and an admin panel.

## Run it

```bash
docker compose -f docker-compose.dev.yml up -d          # MongoDB on localhost
cd server && cp .env.example .env && npm install && npm run dev
cd ../client && npm install && npm run dev               # http://localhost:5173
```

Sign up (the verification link is printed in the API log when `SMTP_URL` is empty), click **Open sample client**, or upload the files in [`samples/`](samples/).

Production: fill in `server/.env` (Razorpay live keys, SMTP, an HTTPS `CLIENT_URL`), run `docker compose up -d --build`, and put HTTPS in front of port 8080. See [SECURITY.md](SECURITY.md) for the go-live checklist.

## Tests

```bash
cd server && npm test     # 74 tests: engine, security, billing, product API (needs MongoDB at MONGO_URI)
cd client && npm test     # 20 UI tests
```

- **Engine (36 tests):** GSTIN checksums, Indian number and date formats, invoice-number matching, the GSTR-2B and register parsers, every reconciliation scenario and its rupee amounts, deadlines, IMS advice, a random-data invariant test, determinism, and 10,000 invoices on each side in under 5 s.
- **Product API (13 tests):** access isolation between firms, every upload failure mode, the plan limit, filters, search, pagination, review carry-over, supplier messages, the Excel export and cascade delete.
- **Platform (25 tests):** authentication, session rotation and theft detection, payments and webhooks, the admin panel.
- **End to end:** the full workflow was also run in real Chrome against the real API and database, including real file uploads and the Excel download. That run produced `docs/demo.mp4`.

## Layout

```
server/src/engine/     reconciliation engine (pure JS, no I/O): gstin, normalize, gstr2b, books, match, sample
server/src/services/   file reading, persistence of runs, Excel export
server/src/routes/     auth, billing, admin, clients (uploads, reconcile, follow-ups), runs (items, review, export)
client/src/pages/      Landing, Dashboard (clients), Client (uploads), Run (results, suppliers), Billing, Settings, Admin
```

## Limits (v1)

- GSTR-2B must be the **JSON** download. The Excel version of 2B is not read yet.
- ISD and import (IMPG) entries are counted but not reconciled.
- Reason codes for "ITC not available" are shown with GSTN's code. Only the common codes (P, C) are labelled.
- ITC Guard is a working aid. Verify results before filing returns or taking IMS actions.

## License

Proprietary. All rights reserved. See [LICENSE](LICENSE).
