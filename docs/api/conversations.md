# Conversations API contract

The clients who wait for our staff. For `ADMIN` and `DISPATCHER` (401 when not signed in, 403 for `BUSINESS`).
The screen is `/dispatch/messages`.

The bot goes silent for a client, for 12 hours, when they:

- tap **Talk to us**;
- send a voice note, a photo, a video or a file: the bot can't read those.

A tap on Confirm or No, thanks still counts meanwhile.

## GET /api/conversations

At most 50: those without an answer first, then the longest wait.

```json
{
  "data": [
    {
      "clientId": 7, "name": "Rana", "waId": "96170123456", "lastInboundAt": "2027-01-01T16:02:00.000Z", "answered": false,
      "messages": [
        { "id": 91, "from": "client", "staffName": null, "type": "audio", "text": null, "hasFile": true, "failed": false,
          "createdAt": "2027-01-01T16:02:00.000Z" }
      ]
    }
  ]
}
```

- `messages`: the last 12 of both sides, oldest first. `from` is `client`, `bot` or `staff` (then `staffName` says who).
- `text`: the words, the title of a tapped button, or the caption of a photo. `failed`: ours, and WhatsApp refused it.
- `answered`: our staff wrote after the client's last message.

A client stays in the list after the 12 hours, until they write again (the bot then answers) or our staff send them back.

## POST /api/conversations/:clientId/reply

`{ "text": "Your rider is 5 minutes away" }`, 1-4000 characters. Sent on WhatsApp as it is; the client does not see who
wrote it. The bot stays silent for 12 more hours.

| Status | Code | When |
|---|---|---|
| 409 | `CONVERSATION_CHANGED` | The client is back with the bot |
| 409 | `WINDOW_CLOSED` | More than 24 hours since the client's last message: WhatsApp refuses it, so call them |
| 502 | `SEND_FAILED` | WhatsApp did not take it. It stays in the list as `failed` |

## GET /api/conversations/:clientId/media/:messageId

The voice note, photo, video or file of a message with `hasFile`. We keep no copy: it comes from WhatsApp each time, and
WhatsApp keeps it for **7 days**, then this is a 410. Documents are only downloaded, never shown as a page. 404 when the
message has no file or belongs to another client.

## POST /api/conversations/:clientId/back-to-bot

```json
{ "seen": { "lastInboundAt": "2027-01-01T16:02:00.000Z" } }
```

The bot answers this client again, from their next message. Nothing is sent to them.
409 `CONVERSATION_CHANGED` when the client wrote since, or is not waiting any more.
