# Hub API v0.2

**Status: draft for comment, 31 December 2026.** Nobody runs this yet, no product supports it, and there is no test for it.
Anything here may change. If you run a darts service or make an app, section 13 lists the questions where your answer helps most.

New in v0.2: three ways to connect an app (1.3), accounts for players of other makers' apps (4.4), and a service that signs for
another maker's players (5.1). Passes and messages have the same form as in v0.1. Section 16 lists every change.

## 1. What it is for

Ada plays in one app, Ben in another. Ben sends Ada a link, she taps it, and they play. Neither changes app, and
neither makes a new account.

The Hub API is the third specification of AnyDart. The Scorer Protocol connects a scorer to an app. The
[Match API](match-protocol-v0.md) connects an app to the server that runs a match. The Hub API lets that server accept
a player whose account is **somewhere else**.

It adds three things and nothing more:

1. a **pass**: "this is my player", signed by the service where the player has an account;
2. a **result** that goes back to that service after the match;
3. a **message when a player leaves**, so that the other side deletes them too.

The match itself is played with the calls of the Match API. No call is added to a match. Some calls are closed to visitors
(section 6.2), and a few answers change for them (section 11).

### 1.1 Two roles

| Role | What it does | What it needs |
|---|---|---|
| **Player service** | Has the player's account, signs passes, receives results | A web address, a signing key, an inbox. **It does not have to run matches or speak the Match API** |
| **Match hub** | Runs matches with the Match API, accepts passes, sends results | The Match API, a sign-in address that takes passes, and an inbox |

One service may have both roles. An app maker with accounts of its own, but without a match server, is a player service.
Its players can then play on any match hub that accepts it. A maker can start there and stay there.

### 1.2 Words

- A **visitor** is a player who plays on a match hub with a pass.
- A **service** is a player service, a match hub, or both.
- The **name** of a service is its host name in lower case and ASCII form (`xn--...`), with the port only if it is not
  443: `example.org`. A service needs the whole host for itself. A visitor is shown as `ada@example.org`.
- MUST, SHOULD and MAY are used as in RFC 2119.

### 1.3 Three ways to connect an app

| | The player's account is | The app's maker builds |
|---|---|---|
| **A. Your own accounts** | With you, the app's maker | An app that plays with the Match API, and a server that is a player service. A platform you have an agreement with can be the player service for you (section 5.1). You then still need a server that signs your players in |
| **B. An account at another service** | At **one** service that opens accounts to players of other makers' apps (section 4.4) | An app that signs the player in there, asks for passes, and plays with the Match API. No server |
| **C. An account on each match hub** | On every hub the player plays on | An app that signs in to each hub and plays with the Match API. No server, and nothing from this document |

- **A and B look the same to a match hub.** It gets a pass and checks it (section 5.3).
- An app can offer more than one way.
- On the service where players have their account they need no pass. If it is also a match hub, the app signs in there and plays, as
  in C.
- **In B the players depend on the service with the account.** If it closes or shuts a player out, that player's visits end. An account
  cannot be moved to another service yet (section 14).
- In B the result goes to the service with the account, not to the app's maker. The app can read it from the match, with its visitor
  token.

**The darts take the short way.** In all three ways the darts go to the match hub from the app, or from the server of the app's maker,
and never through another service. Two services never pass a running match to each other: between them there are only the messages of
section 7. So one server keeps score, and a player service that is down does not stop a match, unless the darts go
through its server (section 9).

**If your app has a server,** we suggest two steps: the server gets the pass, and the app then plays directly with the visitor token. The
secrets stay on the server, and the darts make no detour. The server may also play for the app and translate between calls of its
own and the Match API. To the match hub it is then the app. But if that server goes down during a match, your player cannot go on, and
the opponent may claim the win.

## 2. Principles

1. **One match, one match hub.** It holds the only log, applies the rules and decides the result. No second server keeps
   score. A rematch stays on the same hub.
2. **A signature proves who speaks, not that it is true.** So a service may speak only about its own players and its own
   matches.
3. **Nobody has to accept anybody.** Every operator decides which services it accepts and may shut out a player or a whole
   service at any time.
4. **No machine in the middle.** The two services talk to each other directly. A public list says which services exist
   (section 10). If the list is down, everybody keeps playing.
5. **As little personal data as possible.** Never an email address, a real name or a birth date.
6. **The player agrees first**, both the one who visits and the one who receives.

## 3. A visit, step by step

```
  player service example.org                        match hub example.com
        ^        |                                     ^    |
   1. "a pass,   | 2. pass                 3. pass,    |    | 4. visitor token
       please"   v                         then play   |    v
        +------ Ada's app -----------------------------+    Ben's app plays as always
        ^                                              |
        +------------- 5. signed result ---------------+
```

1. Ada opens Ben's link, `https://example.com/c/H4T9KP`. Her app reads the host name from it and asks her own service for a
   pass to `https://example.com`.
2. Her service checks section 5.1 and answers with a pass that lives 5 minutes.
3. The app sends the pass to the token address of `example.com`. The app may do this itself or through its maker's server.
4. The match hub checks section 5.3 and answers with a visitor token. The app plays with the calls of the Match API.
5. When the match is over, the match hub sends the signed result to the inbox of `example.org`.

An app MUST NOT send the login for its own service to a match hub, and a match hub MUST NOT ask for one. A link carries a
code only, never a login.

## 4. Who a service is

### 4.1 The description

Every service answers `GET /.well-known/anydart-hub` with JSON, without a sign-in:

```json
{
  "hub_api": ["0.2"],
  "issuer": "https://example.org",
  "roles": ["players"],
  "name": "Example Darts",
  "operator": "Example Darts Ltd, United Kingdom",
  "contact": "mailto:abuse@example.org",
  "jwks_uri": "https://example.org/.well-known/anydart-keys.json",
  "inbox": "https://example.org/anydart/inbox"
}
```

| Member | Role | Meaning |
|---|---|---|
| `hub_api` | both | The versions of this document it speaks |
| `issuer` | both | `https://` and the name of the service, without a path and without a closing slash. MUST equal the address the file was read from |
| `roles` | both | `players`, `matches`, or both |
| `name`, `operator`, `contact` | both | For people: who runs it, and where to report abuse or a security problem (`mailto:` or `https:`) |
| `jwks_uri` | both | The public keys (section 4.2) |
| `inbox` | both | Where signed messages go (section 7) |
| `pass_endpoint` | players | Where an app of another maker asks for a pass (section 5.1). Left out if there is no such call |
| `match_api` | matches | Base address of the Match API: `https://example.com/api/v0` |
| `token_endpoint` | matches | Where a pass is exchanged for a token (section 5.2) |
| `accounts` | players | Only if the service opens accounts to players of other makers' apps (section 4.4): `{ "sign_up": "open", "page": "https://example.org/join" }` |
| `visits` | matches | `{ "open": true, "lobby": false }`: whether visitors are accepted now, and whether they may see and join open games (section 6.2) |

All these addresses, except `contact`, MUST have the same origin as `issuer`: `https`, same host, same port. In a match hub, `issuer`
and `token_endpoint` MUST equal those in `/.well-known/oauth-authorization-server` (RFC 8414), and `grant_types_supported` there
MUST contain `urn:ietf:params:oauth:grant-type:jwt-bearer`. A reader ignores members it does not know.

A match hub MUST let web apps read its description from another origin, with `Access-Control-Allow-Origin: *`. Otherwise a web app
without a server cannot find the token address.

### 4.2 Keys

- Signatures are JWS in compact form (RFC 7515) with **ES256** and no other method. Keys are published as a JWK Set
  (RFC 7517). Each key has a `kid`, `"use": "sig"` and `"alg": "ES256"`. The file MUST NOT hold a private key.
- A reader believes a key file for **at most 1 hour**. For an unknown `kid` it reads the file again, at most once a minute
  per service.
- A description is believed for at most 24 hours.
- **"No key" is not "wrong signature".** If the key file cannot be read now, or the `kid` is unknown and the file may not be read
  again yet, the receiver answers `503` with `Retry-After`, for a pass and for a message. Only a `kid` that is missing from a file
  read after the message arrived, or a signature that does not fit its key, is a refusal.
- **Planned change:** publish the new key at least a day before its first use. Keep the old one until the last message
  signed with it has expired.
- **Stolen key:** remove it from the file at once and sign again what is still waiting to be sent. From the moment a reader
  no longer finds the key, nothing signed with it counts, whatever its date.
- An operator SHOULD have one action that forgets the keys of another service and ends every login made with its passes.
- **A host name that changes hands is a new service.** Its old visitor accounts are closed and not handed over.
- **A service that changes its host name is a new service too.** So use a name that belongs to you and that you mean to keep. A free
  address of a hosting company is fine for tests and not for real players.

### 4.3 Reading files from another service

A service fetches addresses that a stranger can influence. Therefore the reader:

- fetches nothing for a service it does not accept;
- uses `https` only, checks the certificate and follows no redirect;
- refuses private, local and link-local addresses, checked on the address it really connects to;
- reads at most 64 KiB and waits at most 5 seconds.

The server of an app's maker does the same when it reads the description of a service that a player entered (4.4) or of a match hub
named in a link, and for every address it takes from there. Only the first point does not apply to it.

### 4.4 Accounts for players of other makers' apps

A player service MAY open its accounts to players who use an app of another maker (way B in section 1.3). It says so with
`accounts` in its description. Without that member, it does not.

| Member of `accounts` | Meaning |
|---|---|
| `sign_up` | `open`: anybody can make an account. `invite`: only with an invitation. `closed`: no new accounts now; players who have one can still use it. A reader treats a value it does not know as `closed` |
| `page` | The page where a person makes an account, with the same origin as `issuer` |

A service with `accounts` MUST:

1. Name a `pass_endpoint` and answer there as section 5.1 says.
2. Serve `/.well-known/oauth-authorization-server` (RFC 8414) with the same `issuer`, and in it at least `authorization_endpoint`,
   `token_endpoint`, `revocation_endpoint`, `response_types_supported` with `code`, `grant_types_supported` with `authorization_code`,
   `code_challenge_methods_supported` with `S256`, `token_endpoint_auth_methods_supported` with `none` (an app has no secret), and
   `scopes_supported` with `visit:create`. All these addresses have the same origin as `issuer`.
3. Let any app sign a player in without registering first, as the [Match API](match-protocol-v0.md) describes under "Authorization code
   with PKCE". Offer `POST /oauth/revoke` too, as described there under "Tokens". An app calls it when the player signs out, because
   the token lives 12 months. The rest of the Match API is not needed for this.
4. Say on the consent page, in plain words, what `visit:create` allows: *"This app can play for you on every match hub you have agreed
   to, and on those you agree to later."* The name an app gives itself is shown as not verified.
5. Show the player the apps they let in, and let them take each one back. From then on that app gets no pass. Visitor tokens it already
   has end by themselves after 12 hours, or when a match that is still running then is over (6.4). To end them at once, the player takes
   back the yes for that match hub. The page says first what else this does: it signs the player out of that hub in every app, and the
   hub removes the player's name from old matches (`left`, 7.4).
6. Answer for these players as its own: their age (5.1), reports about them (7.5), and the deletion of their account (7.4). An app's word for
   any of this does not count.
7. Let web apps use its description, its OAuth metadata, `token_endpoint`, `revocation_endpoint`, `pass_endpoint` and, if there is one,
   `device_authorization_endpoint` from another origin, by the rules of the [Match API](match-protocol-v0.md) under "Cross-origin use".

For an app on a device without a browser, a service SHOULD offer the device flow of the Match API too, with
`device_authorization_endpoint` in its OAuth metadata and `urn:ietf:params:oauth:grant-type:device_code` in `grant_types_supported`. This
device token may carry `visit:create` (section 11). Point 4 also holds for the page where the player approves the device.

An app that uses way B SHOULD let its players choose the service, and enter the address of one the app does not know. Such an address
can belong to anybody. So the app MUST:

- check that `issuer` in the description and in the OAuth metadata is the address it asked, and that all addresses it uses from them have
  the same origin;
- open the sign-in page in the browser and not inside the app, and never ask for the player's password or code itself;
- stop if `iss` in the answer to the sign-in is missing or is not this `issuer`. Otherwise a dishonest service can send the player to the
  page of an honest one and get the login;
- in the device flow, where no `iss` comes back, show `verification_uri` and `verification_uri_complete`, also as a QR code, only if
  they have this origin, for the same reason;
- open or show `details.url` of `consent_needed` (5.1) only if it has this origin;
- send the code and the token to this origin only.

If the app finds no `accounts` in the description, it says that this service does not take players of other apps.

## 5. Passes

### 5.1 Before a player service signs one

A player service MUST sign a pass only if all of these are true. The only exception is for another maker's players, below.

1. The player is signed in with it now, is not suspended, and has switched on play with other services. The switch is off
   at first. A token with the scope `visit:create` that is still good counts as signed in.
2. The player has said, to the service itself, that they are **18 or older**. This version is for adults only. A service that
   never asked does not sign. It is enough to ask once, when the player switches this on: a service does not have to ask all its
   players, and it does not need a birth date.
3. The player agreed to **this** match hub, once, on a page of the player service and not only in the app. The page says
   what goes there: *"You are about to play on example.com. It will get your player name, that you are an adult, your internet
   address and your darts of this match. If your opponent comes from another service, that service gets your
   player name and the result too, and may pass them on to the maker of your opponent's app."* The player can see each such yes later and take it back.
4. The player service accepts that match hub, and the address asked for equals the `issuer` in the hub's description.

**Signing for another maker's players.** A service MAY sign for players whose accounts are with an app's maker, if the two have an
agreement. A platform for several apps can do this, so that each maker needs no service of its own. Then:

- To a match hub these are the players of the service. The service answers for them as if they had their account with it, and the match
  hub deals only with the service.
- `sub` and `handle` belong to one player of one maker and are unique in the whole service. Two makers can each have an `ada`; the service
  gives one of them another handle.
- **The exception to steps 1 to 3:** the maker signs the player in, and may ask the questions on a page of its own server, not only in
  the app. The page has the same text and adds who signs: *"example.org signs for you. It gets your player name and your results, and
  other players see you as ada@example.org."*
- **For each pass** the maker's server, signed in with a secret of its own, names the player and the match hub. It says that this player
  is signed in there now, is 18 or older, has switched on play with other services and has agreed to this match hub. Without that the
  service does not sign. A secret inside an app is not enough.
- The service MUST accept a maker's word only for that maker's own players. It still checks itself that it has not suspended the
  player, and step 4.
- The maker tells the service at once when a player leaves, is shut out, may play again after that, or takes back a yes, and the
  service sends it on (7.4).
- The service may pass a result on to the maker of that player, and to no other maker. The maker does not change it and shows where the
  match was played (7.3). The service then also passes on every correction, and every `player_ended` about an opponent, at once. The
  maker hides the name at once and erases it within 7 days (7.4). The service answers for this too.

How an app asks for a pass is private if the app's maker runs the player service or has such an agreement with it. In every other case
the call is:

```
POST <pass_endpoint>
Authorization: Bearer <the player's token for this service>
Content-Type: application/json

{ "hub": "https://example.com" }

200 { "pass": "<the signed pass>", "expires_in": 300 }
403 { "error": { "code": "consent_needed", "message": "...", "details": { "url": "https://example.org/visits/allow?hub=example.com" } } }
```

It needs a scope of its own, `visit:create`, which the player sees on the consent page.

- **`consent_needed`** is the answer whenever the player can still put it right: the switch of step 1 is off, the question of step 2 was
  never answered, or the yes of step 3 is missing. `details.url` is one page that asks for everything that is missing. The app opens it
  in a browser, or shows it as a QR code on a device without one. That browser may be signed in to another account, so the page shows
  whose yes it asks for and lets the person change the account first.
- When the player comes back, the app asks for the pass again. After a QR code nobody comes back: the app asks again every 5 seconds,
  for at most 15 minutes.
- A token that is wrong, has ended or was taken back is `401`: the app signs the player in again. A good token without `visit:create` is
  `403` with the code `insufficient_scope`, as in the Match API: the app signs the player in again and asks for this scope.
- Any other refusal is `403` with the code `visit_refused`.

### 5.2 The pass

A pass is a JWT (RFC 7519), used as the assertion of the JWT bearer grant (RFC 7523). Header and content:

```json
{ "alg": "ES256", "typ": "anydart-pass+jwt", "kid": "2026-12" }
```

```json
{
  "iss": "https://example.org",
  "aud": "https://example.com",
  "sub": "v_7Qm2x9Kd4T",
  "iat": 1798401600,
  "exp": 1798401900,
  "jti": "3f9c1a7e52d84b06",
  "client_id": "https://app.example.org",
  "handle": "ada",
  "display_name": "Ada",
  "age_over": 18
}
```

| Member | Meaning |
|---|---|
| `iss`, `aud` | The `issuer` of the player service and of the match hub. `aud` is one text, not a list |
| `sub` | The player's id **towards this match hub**: lasting, 1 to 64 characters of `[A-Za-z0-9_-]`, different for every match hub, and never given to another player. After `left` the same player keeps it. This stops two hubs from linking a player by the id; the handle still can |
| `iat`, `exp` | Seconds since 1970. `exp` is at most 300 after `iat` |
| `jti` | New and random for each pass: 16 to 64 characters of `[A-Za-z0-9_-]`, with at least 64 random bits |
| `client_id` | The app, in way B the `client_id` it signed in with. A label only; it proves nothing |
| `handle` | 1 to 64 letters, digits or `_`, without a host name |
| `display_name` | 1 to 64 characters. Not trusted: see 5.3 step 7 |
| `age_over` | A whole number, 18 or more. The player's own statement, unless the service has checked it. Never a birth date |

The app exchanges it at the match hub:

```
POST /oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer
&assertion=<the pass>
&client_id=https://app.example.org
&scope=match:play match:read challenge:write profile:read
```

(Shown on several lines, and not encoded, for reading.) `client_id` in the request is optional. The hub uses the one in the pass, and
refuses with `pass_invalid` if both are there and differ. The answer is the token answer of the Match API. `expires_in` is at
least 21600 (6 hours) and at most 43200 (12 hours), and there is no refresh token.

### 5.3 What the match hub checks, in this order

1. **Size.** A pass is at most 4 KiB. Nothing longer is read.
2. **Sender.** `iss` is a service this hub accepts, with the role `players`. Otherwise it refuses and fetches nothing.
3. **Signature.** ES256, with a key from the sender's own key file. A key, a certificate or an address inside the pass
   (`jwk`, `jku`, `x5u`, `x5c`) is ignored.
4. **Kind.** `typ` is `anydart-pass+jwt`, so that no other signed text can be used as a pass.
5. **Receiver.** `aud` is this hub's own `issuer`.
6. **Time.** `iat` is at most 60 seconds in the future, `exp` has not passed by more than 60 seconds, and `exp` is at most
   300 seconds after `iat`.
7. **Content.** Every member has its form, `age_over` is there and is 18 or more. Names are untrusted text: they go through
   the hub's own name filter and are never shown as anything but text.
8. **Player.** The player is not shut out here, visits are open, and no `player_ended` with `deleted`, `left` or `suspended` has come
   for this player with a `changed_at` equal to or later than the `iat` of the pass. For this check the hub keeps such a message
   for 10 minutes even if it does not know the player.
9. **Once.** The pair of `iss` and `jti` is new. It is stored until `exp` plus 60 seconds, in the same database step that
   creates the token.

The scope is checked before step 9, so `invalid_scope` does not use up the pass. **An app never sends a pass twice.** If no answer
arrives, it asks for a new pass and sends that, at most three times.

A refusal is `400` with the OAuth body, always with `"error": "invalid_grant"` (or `invalid_scope`), and
`error_description` with one of these texts:

| `error_description` | When | The app |
|---|---|---|
| `pass_expired` | Step 6 | Asks for a new pass, once |
| `pass_invalid` | Steps 1, 3, 4, 5, 7 and 9 | Tells the player that it did not work |
| `visit_refused` | Steps 2 and 8 | Tells the player that this hub does not take the visit. It gives no reason |

If the sender's keys cannot be read now (section 4.2), the answer is `503` with `Retry-After` and `"error":
"temporarily_unavailable"`. The app tries again after that time, with a new pass.

The steps of the check may be logged for the operator. A pass or a token MUST NOT be written to a log.

## 6. The visitor on the match hub

### 6.1 The account

- The hub keeps one visitor account for each pair of `iss` and `sub`. That pair is the key everywhere, never the handle: a
  handle can change and go to somebody else.
- It is never joined to another account because a name or an address looks alike.
- A visitor has no other way to sign in, cannot create tokens and cannot approve apps or devices.
- Wherever a visitor's name is shown, the name of the service stands beside it: `Ada (ada@example.org)`.
- After 12 months without a visit, the hub deletes the visitor. It tells the services that got the name as an opponent as in 7.2, with the second of its own deletion as `changed_at`.

### 6.2 What a visitor may do

| | This version |
|---|---|
| Open, accept and decline a challenge by link or code | yes |
| Play, correct a dart, resign, claim, offer a rematch | yes |
| Ready-made phrases, blocking, reporting | yes, where the hub has them |
| See the open games of the hub, take a place in one, or offer one | only if the hub sets `visits.lobby` to `true` |
| Rated matches, leagues, rankings, tournaments | no |
| Typed chat, camera pictures, uploads | no |
| Profiles, histories and lists of other players | no |

**Scopes are not enough.** In the Match API any valid token may read profiles, histories and rankings, and `match:read` also opens
other members' matches. A match hub MUST mark visitor tokens and allow **only** these calls:

- `GET account`, `DELETE token` and `stream/events`;
- the `challenge` calls, never with `rated: true` or `listed: true`;
- the calls under `match/{id}` for a match the visitor plays in, without `video/*` and without typed chat;
- the calls to block and to report a player of the same match, challenge or open game, once the Match API has a scope for them
  (section 11);
- the open-match calls named below, if `visits.lobby` is `true`.

Every other call, also one added later, is `403 forbidden`. The names a visitor needs are already in the match, the challenge and
the open game. Otherwise a dishonest service could copy the member list with one invented player.

**Open games.** Many small apps have the same problem: an empty lobby. With `visits.lobby` a match hub opens the **open matches** of
the Match API to visitors: `GET open-matches`, `GET` and `POST open-match`, `open-match/{code}/ready` and `open-match/{code}/cancel`.
The Match API describes these calls for a later release: a hub can offer them only if its capability `open_matches` is `true`.
They need the scope `challenge:write`. Seeks and `GET lobby` stay closed. Visitors see and make only unrated games with 2 seats. A
game appears there only if its creator plays visitors (6.3).

### 6.3 The other player agrees too

A player of the match hub meets visitors only if they have told the hub that they are **18 or older** and have switched on "Play
visitors from other services". The switch is off at first. Its text says: *"Your player name and the result of each match
with a visitor go to the service the visitor comes from, which may pass them on to the maker of the visitor's app."* When they create a challenge or an open game, the app shows
whether visitors can accept it.

If the switch is off, the player's codes, links and handle give a visitor the same `404` as one that does not exist. The hub checks this
**before** it creates a match, because in the Match API accepting a challenge creates the match at once. As soon as a visitor
has accepted, the app shows the service: *"Ada plays through example.org."*

If a visitor made the challenge or the open game, the app shows the service **before** the player accepts. If the player's switch is
off, the hub refuses with `403` and the code `visitors_off`, and the app offers the switch. Visitors' open games are not listed
for a player whose switch is off.

Until the first dart either player can leave, and then no result is sent. (In a timed match this needs the change in section 11.)

A visitor who meets another visitor is covered by the yes of section 5.1.

### 6.4 Long evenings

A visitor token lives at most 12 hours. That is much longer than the pass, and RFC 7521 advises against such a gap. It is chosen
because a match must not stop for a sign-in, and `player_ended` ends a token early.

- If less than 3 hours are left, the app gets a new pass before it creates or accepts a challenge, an open match or a rematch, or
  takes a place in an open match. With an older token the hub refuses these calls with `403` and the code `new_pass_needed`. The
  token stays good for everything else.
- A new pass does not end older tokens. A seat stays with the token that claimed it; to change to the new one during a match, the
  app claims the seat again.
- If the 12 hours end during a match, the token stays good for that match only, until the rematch window has closed. A rematch
  then needs a new pass.
- A player who is shut out loses all tokens at once.

### 6.5 Limits

The hub limits new visitors per day, passes per minute and wrong codes per hour, **for each service** as well as for each
visitor. It does not limit passes by internet address alone, because a maker may send all its players through one server.
Over a limit it answers `429` with `Retry-After`.

A pass or a message counts against a service only **after** its signature was found right, because before that anybody can write
any `iss`. Before that the receiver counts only **failed** attempts, by internet address, at the token address and at the inbox. So
a stranger cannot use up the limit of a service, and a server that sends good passes is not slowed down.

## 7. Messages between services

### 7.1 Sending

```
POST <inbox of the receiver>
Content-Type: application/json

{ "message": "<signed text>" }
```

The signature is the only sign-in. The message is a JWT with the header `typ` `anydart-message+jwt` and these members:

| Member | Meaning |
|---|---|
| `iss`, `aud` | The `issuer` of the sender and of the receiver |
| `iat`, `exp` | `exp` is at most 8 days after `iat` |
| `jti` | New for each signed text; the same when the same text is sent again |
| `kind` | `match_result`, `player_ended` or `player_report` |

**The answer is `200 { "received": true }`** as soon as size, sender, signature, kind of text, receiver and time are right. It
means "stop sending", and it does not say what the receiver did with it. So nobody can use the inbox to find out who has an
account. A repeated message gets the same answer and changes nothing. A kind the receiver does not know is answered the
same way and ignored.

| Answer | The sender |
|---|---|
| `200` | Is done |
| `400` (cannot be read, wrong signature, wrong receiver, too old) | Stops and tells its operator |
| `403` (this service is not accepted) | Stops, except for `player_ended`: once a day, for 90 days |
| `429`, `5xx`, no answer | Tries again with growing pauses, from 1 minute up to 6 hours, for 7 days. `player_ended`: after that once a day, until 90 days have passed. Then it tells its operator, who writes to the `contact` |

A text is never sent after its `exp`. To go on, or after a key was stolen, the sender signs the same statement again with a new
`iat`, `exp` and `jti`. That does no harm: a result is recognised by its sender, match and `revision`, and a `player_ended` by its
`changed_at` (7.4).

The receiver checks as in section 5.3, steps 1 to 6 and 9, with these differences: `iss` may have either role, a message is at most 64 KiB, `typ` is
`anydart-message+jwt`, `exp` is at most 8 days after `iat`, and a repeated `jti` is answered with `200` instead of a refusal. The `jti` is stored in the same database step as the effect. It takes messages
from a service it accepted **earlier**, too, because results and deletions must still arrive.

### 7.2 Who may say what

| Message | Sent by | About | It has an effect only if |
|---|---|---|---|
| `match_result` | The match hub of that match | A player of the receiver | The receiver signed the pass named in it, for this player and for exactly this sender, and the match started within 12 hours after the pass |
| `player_ended` | The player service of that player, or the match hub for an opponent it named in a result | The player with this id **from this sender**: a visitor (`iss` and `sub`), or an opponent in a result (`iss` and `player`) | The receiver got exactly this id from exactly this sender. For an opponent it only removes the name from this sender's results, also if the opponent's own service is a third one. It never touches an account of the receiver, or an id that another sender gave |
| `player_report` | The match hub of that match | A player of the receiver | As for a result. A person reads it. It never suspends anybody by itself |

When a match hub gets `deleted` or `left` for a visitor, it hides the name itself at once. When it **erases** the name (within 7
days, section 7.4), it sends `player_ended` with `deleted`, the id it made for that receiver and the same `changed_at`, to every
service that got this visitor as an opponent. If the visitor has come back before that, it sends nothing. If the visitor comes
back later, the hub makes a new id for each receiver, so that old results keep "Deleted player".

### 7.3 The result

```json
{
  "iss": "https://example.com",
  "aud": "https://example.org",
  "iat": 1798402875,
  "exp": 1799094075,
  "jti": "91d0c6b2aa474f3e",
  "kind": "match_result",
  "revision": 1,
  "pass": "3f9c1a7e52d84b06",
  "match": {
    "id": "m_01kag2x4h7n9q3s5v8y0b2d4f6",
    "home": "example.com",
    "rated": false,
    "started_at": "2026-12-27T20:00:49.640Z",
    "finished_at": "2026-12-27T20:21:12.345Z",
    "rules": { "game": "x01", "start": 501, "in": "single", "out": "double", "bull": "split",
               "format": { "sets_to_win": 1, "legs_to_win": 3 }, "throw_order": "random", "visit_seconds": null }
  },
  "seats": [
    { "seat": "p1", "service": "example.com", "player": "v_c81LwZr5Hn", "handle": "ben", "trust": "manual", "sets": 0, "legs": 1 },
    { "seat": "p2", "service": "example.org", "player": "v_7Qm2x9Kd4T", "handle": "ada", "trust": "auto", "sets": 1, "legs": 3 }
  ],
  "result": { "result": "legs", "winner": "p2", "by": "p2" },
  "log_sha256": "0000000000000000000000000000000000000000000000000000000000000000"
}
```

- `pass` is the `jti` of the visitor's last pass before the match started. A player service keeps the `jti`, the `sub` and the
  match hub of every pass it signed for at least 90 days.
- `sets` and `legs` in a seat are what that player won in the whole match.
- `match.home` is the name of the sender. `rules` and `result` are the objects of the Match API. `trust` is `auto` (a scorer saw
  the darts) or `manual` (typed). It does not say whether the opponent could watch the board by camera. In this version nobody can in
  a match with a visitor (6.2). Before that is opened, the result gets a member for it.
- `player` of the opponent is an id the match hub made **for this receiver**. It uses the same id in a later `player_ended`.
- `log_sha256` is the SHA-256, in lower-case hex, of the bytes of `GET match/{id}/log` without `since`, as the visitor gets them:
  from the line with `seq` 1 to the line of `match_finished`, each line with its closing `\n`, without transfer coding or
  compression. The hub must send those bytes unchanged each time, until a name in them
  has to be erased. (The value above is a placeholder.)
- **Corrections.** If the result changes later, the hub sends the whole message again with a higher `revision` and a new `jti`.
  The receiver ignores a `revision` that is not higher than the one it has.
- A result is sent only for a match with 2 seats that was started and did not end with `abort`.
- **One message for each visitor**, also if both come from the same service, each with that visitor's own `pass`. The receiver
  ignores a message in which no seat has the receiver as `service` and the `sub` of that pass as `player`.

The receiver decides what a result means at home: show it, count it, or ignore it. It MUST NOT change it, and it MUST show where
the match was played. **It does not count for a ranking in this version**, because one service cannot prove the honesty of
another.

### 7.4 A player leaves

```json
{ "kind": "player_ended", "player": "v_7Qm2x9Kd4T", "state": "deleted", "changed_at": 1798500000 }
```

(Only the members of its own; `iss`, `aud`, `iat`, `exp` and `jti` are there as always.) `state` is:

| `state` | When | The receiver |
|---|---|---|
| `deleted` | The account was deleted | Ends the logins, hides the name at once, erases it within 7 days. The match stays, with "Deleted player" |
| `left` | The player took back the yes for this match hub | The same |
| `suspended` | The player service shut the player out | Ends the logins and accepts no new pass until `restored` |
| `restored` | The suspension is over | Accepts passes again |

No reason is sent. **`changed_at`** is the second in which the state changed. It stays the same when the message is signed again, and
MUST NOT be later than `iat`. For one player and one receiver each new state has a higher `changed_at` than the state before; if two
changes fall into the same second, the sender waits for the next one. Messages can arrive in the wrong order, so the receiver ignores one whose `changed_at` is not later
than the last one it applied for this player, or earlier than the `iat` of the newest pass it accepted for this player.

The 7 days are a protection if somebody deletes players with a stolen key: until then a valid pass with an `iat` after
`changed_at` takes `deleted` or `left` back.

Once an opponent's account has ended, no result with that name is sent any more. A waiting or later result has `"handle": null`
for this player, and is signed again if needed. The receiver shows "Deleted player".

### 7.5 A report

```json
{ "kind": "player_report", "pass": "3f9c1a7e52d84b06", "match": "m_01kag2x4h7n9q3s5v8y0b2d4f6", "reason": "cheating" }
```

`reason` is `cheating`, `abuse`, `name` or `other`. A `text` of at most 1000 characters is added only if the person who
reported agreed to it. The message does not say who reported. In a match of two that is easy to guess, so the app says so
before the report is sent.

## 8. Personal data

| Goes to the match hub | Goes to the player service of the visitor | Never sent by either |
|---|---|---|
| An id made for that hub, handle, display name, "18 or older", darts and result of the matches there. The hub also sees the internet address | The opponent's handle and an id made for this receiver, and the result | Email, real name, birth date, payment, other matches, friends, who blocked whom |

- **If a service signs for another maker's players (5.1),** that maker may get the results of its own players too, with the opponent's
  handle. It erases the name when the service has to.
- **Remember where a player was sent.** A service keeps a list of every service that got a player's data, as a visitor **or as
  the opponent in a result**. When the account ends it tells all of them.
- **Blocks** stay when a visitor leaves, as a checksum of `iss` and `sub`, so that leaving and coming back does not remove
  them. Nobody is told about a block, also not the other service.
- **Your own law applies to you.** Two operators that share player data each have duties of their own. This document is not
  legal advice, and following it does not make a service lawful. This version is for adults only partly to keep those duties
  small. Before real visitors play, both operators need a privacy notice that names the exchange, and an agreement between
  them. Common terms that every listed service accepts once are planned and not written yet.

## 9. When something breaks

| Goes down during a match | What happens |
|---|---|
| The player service | Nothing, if the darts do not go through its server (1.3). The result waits and is sent later. Nobody gets a new pass from it until it is back |
| The match hub, for a short time | The match goes on from its log, as the Match API describes |
| The match hub, for good | There is no result. The player service MUST NOT invent one |
| The public list | Nothing. Services accepted before stay accepted |

**What no check can stop.** An accepted match hub can lie about a player who really visited it. An accepted player service can
invent players. That is why visiting matches are unrated, why each player sees the results with the name of the hub and can say
"I did not play this", and why every operator can shut out a service.

## 10. The public list

anydart.com/hubs will list services that anybody can check: a page for people, and a signed file with the same content for
services. **It is empty today, and the file does not exist yet.**

- **By default a service will accept the services on the list,** once there is one. Its operator can add others, and can refuse any that are on it.
  The operator's own choice always wins. Not being on the list forbids nothing.
- **An entry holds** the name, operator, contact, roles, versions, date and result of the last test, the status, and whether the service
  opens accounts to players of other makers' apps. No player
  numbers and no ranking; the order is A to Z.
- **To get on it:** pass the test (which has to be written first), name a contact for abuse and security, and accept the
  common terms. The steps are the same for everybody, and there is no fee.
- **To be taken off:** the operator asks; or a new test fails and is not repaired within 60 days; or the rules are broken. There is
  always a written reason, 14 days to answer, and an appeal. Only danger to players, such as a stolen key, pauses an entry at
  once.
- **Who decides:** AnyDart LLC today, by these rules. Later it is meant to be a committee. The person who runs AnyDart LLC also has
  a separate darts business. Its services take the same test and the same steps, and are marked.
- A pause or removal stops **new** visits. A running match goes on, and results and deletions are still delivered.
- The file is a JWS with the `typ` `anydart-list+jwt`, a `serial` that only rises and an `exp` 30 days ahead. A reader fetches it once
  a day and refuses a lower `serial`. The keys that sign the list will be printed in this
  document, a main one and a spare one, before the first file is published. A key found only beside the file proves nothing. **Until
  they are printed here, no service may accept another one because of a list.** When the file has expired, services accepted before stay accepted and only new ones wait.

## 11. What the Match API has to change

The Match API v0.2 was written with one hub in mind. These changes are planned for its next version and are **not** in v0.2:

| Now | Planned |
|---|---|
| `home` is the fixed word `anydart` | The name of the match hub: `example.com` |
| A player is shown by `handle` alone | Visitors have `home` as well, and are shown as `ada@example.org` |
| `source_url`, `licence`, `commit` and similar are required | Optional, because a hub does not have to be open source |
| All capabilities and limits are required | A missing capability means `false` |
| Blocking and reporting cannot be done with a token | A scope of their own |
| `abort` is refused in a timed match | Allowed before the first dart if a visitor plays |
| There is no error code for a visitor token that is too old for a new match | `new_pass_needed` (`403`) |
| There is no error code for a player who does not take visitors | `visitors_off` (`403`) |
| There is no scope for passes, and a device token may carry only the device scopes | `visit:create`, also on a device token, for a service that opens its accounts (4.4) |
| It is not said which `Content-Type` a call without a body needs | None; the hub accepts the call with or without one |
| The address of a match link is not described | `https://<hub>/c/<code>`, readable without an account |

A service that only has the role `players` is touched by one of them at most: the scope `visit:create`, and only if it opens its
accounts (4.4).

## 12. Checklist

**A player service**

1. Host the description and the key file (4.1, 4.2).
2. Ask players once whether they are 18 or older and want to play on other services, and once for each match hub (5.1).
3. Sign passes (5.2).
4. Take messages in the inbox and check them (7.1, 7.2).
5. Tell the others when a player leaves (7.4).
6. Only if you open accounts to players of other makers' apps: the entry `accounts`, the sign-in, the call for a pass and the list of
   apps (4.4, 5.1).
7. Only if you sign for another maker's players: the agreement and the rules of 5.1.

**An app without a service of its own (way B)**

1. Let the player choose a service. Read its description, and check that `accounts` and `pass_endpoint` are there (4.4).
2. Sign the player in there, with the scope `visit:create`, and make the checks at the end of 4.4.
3. For a link to another host, ask for a pass. If the answer is `consent_needed`, open the page (5.1).
4. Read the description of the match hub (4.1). Send the pass to its `token_endpoint`, once, and play with the calls of the Match API at
   its `match_api` (5.2, 5.3).
5. For a link to the player's own service, ask for no pass. Sign in with the scopes of the Match API and play.

**A match hub**, besides the Match API

1. Host the description and the key file.
2. Take passes at the token address and check them in the given order (5.3).
3. Mark visitor tokens and close what is closed to them (6.2).
4. Ask its own players before they meet a visitor (6.3).
5. Send results, corrections, reports and deletions, and try again when the other side is down (7).

An implementation can be tried with this pass. It was signed with a key made only for this example, and the private half was
thrown away. Set the clock to `1798401700` for the test:

```json
{
 "keys": [
  {
   "kty": "EC",
   "crv": "P-256",
   "x": "lhURF3qoN__tJT3xG3GpRE3eFToquwwVFTlunOcnkEo",
   "y": "1lD_Qv8Usx1OHy3AQdCNchQMSGNtPs2S23eefU79QdQ",
   "kid": "2026-12",
   "use": "sig",
   "alg": "ES256"
  }
 ]
}
```

```
eyJhbGciOiJFUzI1NiIsInR5cCI6ImFueWRhcnQtcGFzcytqd3QiLCJraWQiOiIyMDI2LTEyIn0.eyJpc3MiOiJodHRwczovL2V4YW1wbGUub3JnIiwiYXVkIjoiaHR0cHM6Ly9leGFtcGxlLmNvbSIsInN1YiI6InZfN1FtMng5S2Q0VCIsImlhdCI6MTc5ODQwMTYwMCwiZXhwIjoxNzk4NDAxOTAwLCJqdGkiOiIzZjljMWE3ZTUyZDg0YjA2IiwiY2xpZW50X2lkIjoiaHR0cHM6Ly9hcHAuZXhhbXBsZS5vcmciLCJoYW5kbGUiOiJhZGEiLCJkaXNwbGF5X25hbWUiOiJBZGEiLCJhZ2Vfb3ZlciI6MTh9.7J6wyO62lRuLEhcx5zOb-wcNtewpP9OrEoeoBe0wyhUqrYOFmYJTPtS3oQybO1RBvxba2f62J33I7SwGfJ8cmg
```

It must be accepted once by a hub with the issuer `https://example.com`, and refused the second time (`pass_invalid`), at
`1798401961` (`pass_expired`), by any other hub, and after any change to it.

## 13. Questions for you

1. **Which of the three ways (1.3) would you take?** If your players exist only inside an app, a pass cannot be signed safely there.
   Would way B work for you? If you have a server but do not want to run a player service, would a platform that signs for you (5.1) help?
2. **Can you host a file at `/.well-known/` on your own host name?** If not, what can you host?
3. **Who should talk to the match hub?** We suggest that your server gets the pass and your app plays. Does that not work for you?
4. **Is the list of open games (6.2) what you need most,** or are links between friends enough?
5. **Is one question per match hub (5.1, 6.3) too much** for your players?
6. **What have you learned from matches between apps** that this text gets wrong?
7. Which games besides X01 and Cricket do you need first?
8. **Would you open accounts to players of other makers' apps (4.4)?** What would keep you from it?

Write to hello@anydart.com, or open an issue in the public repository. Issues are public. Please send nothing confidential.

## 14. Not in this version

Rated matches and shared rankings between services. Leagues and tournaments across services. Players under 18. Friends, typed
chat and camera pictures between services. Two waiting queues that work as one. Matches on the same local network without a
public address. Moving a service to a new host name. Moving an account to another service, for example when an app's maker opens
one of its own. Passing a running match on between two services.

## 15. Licence

This text is published under CC-BY-4.0, like the other two specifications. The licence does not cover the name
AnyDart or its logo.

## 16. Changed since v0.1

v0.1 came out on 30 December 2026. Passes and messages have the same form in both versions, and the receiver checks them in the same way.
So a service does not refuse another one because it speaks the other version. What changed is when a service may sign: v0.1 did not let
another maker ask the questions of section 5.1. `accounts` is new in the description, and a reader of v0.1 ignores it.

- Section 1.3 is new: three ways to connect an app, and which way the darts take.
- Section 4.4 is new: how a service opens accounts to players of other makers' apps. In v0.1 nothing said which service does.
- Section 5.1: a service may sign for another maker's players. A good token with `visit:create` counts as signed in. Also new: when the
  age question is asked, when the answer is `consent_needed` and what an app does then, also on a device without a browser, and what it
  does with a token that is old or lacks the scope.
- Section 5.2: which `client_id` a pass has in way B.
- Section 4.1: web apps can read the description of a match hub. Section 4.3 also binds the server of an app's maker.
- Section 4.2: a new host name makes a new service.
- Sections 5.1, 6.3 and 8: both players read that a result may go on to the maker of an app.
- Section 7.3: what `trust` does not say.
- Section 11: a call without a body, and the scope `visit:create`.
- Sections 9, 10, 12, 13 and 14 follow from these.
