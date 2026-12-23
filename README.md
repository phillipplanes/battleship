# ⚓ Battleship Online

A two-device multiplayer Battleship game. Each player opens the site on their
own phone/laptop, one creates a game and shares a 5-letter code, the other joins,
and you play in real time.

- Classic 10×10 grid with the standard fleet (Carrier 5, Battleship 4, Cruiser 3,
  Submarine 3, Destroyer 2)
- Turn-based firing with hit / miss / **ship-sunk** notifications
- Live shot history log for both players
- Room codes, resume-on-reload, and a victory screen

It uses **Firebase Firestore** for real-time state sync and **Firebase Hosting**
to serve the page. Everything is static (plain HTML/CSS/JS), so you can also
host it on any static host.

---

## One-time setup (~10 minutes)

### 1. Create a Firebase project
1. Go to https://console.firebase.google.com and click **Add project**
   (name it e.g. `battleship-game`). Analytics is optional.
2. In the project, click the **Web (`</>`)** icon to register a web app
   (nickname "battleship", no hosting yet is fine).
3. Copy the `firebaseConfig` object it shows.

### 2. Add your config
Open `firebase-config.js` and paste your values over the `PASTE_...` placeholders.

### 3. Create the Firestore database
1. In the console: **Build → Firestore Database → Create database**
   (start in **production mode**, pick a region near you).
2. **Security rules** (Firestore → Rules tab), paste:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /games/{code} {
      // anyone can read a game; anyone can create/join/play
      allow read, create, update, delete: if true;
    }
  }
}
```

> This is an open-by-design demo (games contain no personal data). For a
> locked-down version, require Firebase Anonymous Auth and add your domain.

### 4. Deploy
Install the Firebase CLI once, then deploy from this folder:

```bash
npm install -g firebase-tools
firebase login
firebase init hosting        # choose: use existing project, public dir "." ,
                             # single-page app: No, overwrite index.html: No
firebase deploy --only hosting
```

Firebase prints your live URL, e.g. `https://battleship-game.web.app`.

### 5. Play
1. Open the URL on device A → enter a name → **Create Game** → note the code.
2. Open the URL on device B → enter a name → **Join Game** → type the code.
3. Place your fleets (click cells, **Rotate**/**Random**/**Clear** buttons),
   then hit **Fleet ready**.
4. Player 1 fires first: click a cell on the enemy grid. Turns alternate
   automatically. Sink all 5 enemy ships to win.

Reloads are safe: if you refresh mid-game, you rejoin your game automatically
(session is stored per browser).

---

## Files

| File | Purpose |
|---|---|
| `index.html` | Entry page, loads Firebase SDK + app |
| `styles.css` | Naval theme styling |
| `game.js` | All game logic: rooms, placement, firing, sync |
| `firebase-config.js` | Your Firebase project credentials (edit this) |
| `firestore.rules` | Recommended security rules (copy into console) |
