# WhatsApp webhook relay

Meta can call only **one** address for a WhatsApp number. Your receipts function already has that address.
This small program (a Cloudflare Worker) becomes the address Meta calls and shares each message:

1. Every request goes **byte for byte to the receipts function**, and that function's answer goes back to Meta.
   For receipts nothing differs from today except one extra hop.
2. Every message or status update is **also copied to the attendance app**, after Meta has been answered,
   with two retries. If the attendance app is down or slow, receipts do not notice.
3. The Meta "Verify and save" check: if you set a `VERIFY_TOKEN` of your own on the Worker, the Worker answers it itself, so **nobody needs the old receipts token**. Any other token still goes to the receipts function, so the old one keeps working too.

It has no database, no login and never logs message contents.

## Settings (set on the Worker in the Cloudflare dashboard, not in this folder)

| Name | What it is |
|---|---|
| `RECEIPTS_URL` | The existing receipts function address (the one in Meta today). |
| `ATTENDANCE_URL` | The attendance webhook: `https://<your site>/api/attendance/webhook`. |
| `ATTENDANCE_COPY` | Set to `off` to stop copies. Receipts keep working exactly the same. |
| `VERIFY_TOKEN` | Optional **secret**: a token of your own for Meta's "Verify and save". Set with `npx wrangler secret put VERIFY_TOKEN`. |

Check it any time at `https://<worker address>/health`. It says what is set, without showing any address.

## Deploy (you, from this folder, on your computer)

1. `cd webhook-relay`
2. `npx wrangler login`  (a browser opens; sign in to Cloudflare)
3. `npx wrangler deploy`  (the first deploy creates the Worker and prints its address, ending in `.workers.dev`)
4. In the Cloudflare dashboard: **Workers & Pages -> school-whatsapp-relay -> Settings -> Variables**, add
   `RECEIPTS_URL` and `ATTENDANCE_URL` (plain text), then save.
5. Open `<worker address>/health`. It should show `"receiptsConfigured": true`.

## Rehearse BEFORE touching the real number

Use the Meta **test number's** app so no test traffic reaches the real receipts function:
1. Set `RECEIPTS_URL` to the test site's attendance webhook (it answers the handshake and checks signatures), and `ATTENDANCE_URL` to the same.
2. In the test app's WhatsApp -> Configuration, set the callback to the Worker address and use the **test site's verify token**.
3. Send a message from the test number. Both calls should be seen. Then switch `ATTENDANCE_COPY` to `off` and see that only the first remains.

## Switch the real number (at a quiet time)

1. Set `RECEIPTS_URL` back to the real receipts function and `ATTENDANCE_URL` to the live site.
2. In Meta (the real number's app) -> WhatsApp -> Configuration, change the callback to the Worker address and type the Worker's **own `VERIFY_TOKEN`** (or the receipts function's old token if you have it), then **Verify and save**.
3. Straight away send a real receipt test and check that the receipts workflow still records it.

## Rollback (one edit)

In Meta -> WhatsApp -> Configuration, put the old receipts function address back as the callback. Nothing else is needed.
