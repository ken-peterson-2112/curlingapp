# Curling PWA

A swipe-to-throw curling game with sweeping mechanics. Installable as an app on Android.

## Files
- `index.html` — The entire game (self-contained with inline React)
- `manifest.json` — PWA manifest for "Add to Home Screen"
- `sw.js` — Service worker for offline play

## Deploy (pick one)

### Option A: GitHub Pages (easiest)
1. Create a new GitHub repo
2. Upload all 3 files to the repo root
3. Go to **Settings → Pages → Source: main branch**
4. Your game will be live at `https://yourusername.github.io/repo-name/`

### Option B: Netlify (drag and drop)
1. Go to [app.netlify.com/drop](https://app.netlify.com/drop)
2. Drag the `curling-pwa` folder onto the page
3. Done — you'll get a URL instantly

### Option C: Vercel
```bash
npm i -g vercel
cd curling-pwa
vercel
```

## Install on Android
1. Open the deployed URL in **Chrome**
2. Chrome should show an "Add to Home Screen" banner automatically
3. If not: tap the **⋮ menu → "Install app"** or **"Add to Home Screen"**
4. The game will appear as an app icon on your home screen
5. It runs fullscreen in portrait mode, just like a native app

## Install on iOS
1. Open in **Safari**
2. Tap the **Share** button → **"Add to Home Screen"**
