# Drive Light controller

A Web Bluetooth page for QStar~ LED lights (the ones the Drive Light app controls). It does what the app doesn't:

- brightness down to 0%
- the two lights' built-in strobes started out of sync (adjustable offset)
- custom strobe patterns timed by the phone (alternate, double/triple flash, breathe, random), with a run time and a scheduled start

Open it in Chrome/Edge on a PC or Android phone, or in the Bluefy browser on iPhone. Tap **Connect** under each light.

Strobes are for parked use only.

Test the protocol encoder: `node protocol.test.mjs`
