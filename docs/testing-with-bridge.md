# Testing with the real Proton Mail Bridge

`test/proton.test.ts` runs against a small stand-in. The same scenarios can run against the real Bridge, signed in to a made-up account on the stand-in server Proton keeps for its own tests. Do it after a change to `proton.ts` or `imap.ts`, and for a new Bridge version. It takes about five minutes and needs Go.

1. Get Bridge's source at the version in use, and build it with `-tags build_qa`: only such a build may use another server than Proton's.
2. Put `bridge/stand-in/main.go` into `cmd/standin/` of that source and build it too. Start it as `standin 9501 9502`.
3. Start Bridge with `BRIDGE_API_HOST=http://127.0.0.1:9501 BRIDGE_API_SKIP_VERIFY=1 BRIDGE_ALLOW_PROXY=1`, a throwaway `HOME`, and no `DBUS_SESSION_BUS_ADDRESS`, so that it can't reach your own keyring: first with `--cli` to `login` as `ada` with the password `made-up-password` and read its own password with `info`, then with `--noninteractive`. Wait until the stand-in has printed its address, and never start Bridge with an empty `BRIDGE_API_HOST`: it then signs in at the real Proton.
4. `MAIL_TEST_BRIDGE="http://127.0.0.1:9502 1143 ada@proton.local <Bridge's password>" node scripts/test.ts test/proton.test.ts`
