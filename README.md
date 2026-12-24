# Scream for It – Chicken Run 🐔
<img width="2940" height="1656" alt="image" src="https://github.com/user-attachments/assets/500cbdd8-af37-4f49-8889-acad44401955" />


A voice-controlled endless runner game where **your voice is the jump button**. Make a soft sound for a small hop, or scream louder to make the chicken leap over taller obstacles.

🎮 **Live Demo:** https://chicken-game-phi.vercel.app

## About the Game

Scream for It is a browser-based arcade game built with HTML, CSS, and vanilla JavaScript. The player controls a running chicken and must time jumps to avoid obstacles. The microphone measures the loudness of your voice and converts it into jump power.

The goal is to survive as long as possible, clear obstacles, earn points, and beat your best score.

## Features

- **Voice-controlled jumping:** Microphone input controls how high the chicken jumps.
- **Dynamic jump height:** Quiet sounds produce small hops; louder shouts produce higher jumps.
- **Live voice meter:** Visual feedback shows detected voice intensity and jump power.
- **Microphone calibration:** Measures background noise.
- **Adjustable sensitivity:** Tune microphone sensitivity from 1 to 10.
- **Multiple obstacles:** Rocks, spikes, crates, barriers, stacks, and towers.
- **Increasing difficulty:** Game speed and obstacle difficulty increase as you progress.
- **Scoring system:** Earn points for distance and clearing obstacles.
- **Local scoreboard:** Save your name and compare scores stored on your device.
- **Keyboard and touch alternatives:** Play without a microphone.
- **Pause, resume, and restart:** Control your game anytime.
- **Responsive layout:** Designed for different screen sizes.

## How to Play

1. Open the [live game](https://chicken-game-phi.vercel.app).
2. Select **Play**.
3. Allow microphone access.
4. Stay quiet during microphone calibration.
5. When the countdown finishes, make a sound to jump.
6. Match your voice intensity to the obstacle:
   - Soft sound = Small hop.
   - Louder sound = Higher jump.
   - Scream = Big leap.
7. Avoid obstacles, collect points, and beat your best score.

## Controls

| Action | Control |
|---|---|
| Jump | Speak, shout, or scream |
| Small jump | Make a soft sound |
| Higher jump | Make a louder sound |
| Keyboard jump | Hold `Space`, `↑`, or `W` |
| Touch jump | Press and hold the screen |
| Pause / Resume | Press `P` or `Escape` |
| Adjust microphone | Use sensitivity slider |
| Recalibrate | Select Recalibrate mic |

**Tip:** Holding the keyboard or touch jump control longer produces a higher jump.

## Obstacles

The game includes several obstacle types:

- Rock
- Spikes
- Crate
- Barrier
- Stack
- Tower

As the run progresses, game speed increases and taller obstacles become more common.

## Scoring

Your score combines distance travelled and obstacle-clear bonuses.

| Result | Bonus points |
|---|---:|
| Perfect clear | +15 |
| Good clear | +5 |
| Other clear | +1 |

The game tracks:
- Total distance
- Obstacles cleared
- Perfect clears
- Best score

The scoreboard stores up to 10 entries in browser local storage.

## Technologies Used

- **HTML5** – Game structure and interface.
- **CSS3** – Styling, responsive layout, animations, and visual effects.
- **JavaScript (Vanilla JS)** – Game logic, physics, input handling, scoring, and rendering.
- **HTML Canvas API** – Drawing the chicken, obstacles, environment, and particle effects.
- **Web Audio API** – Microphone analysis and generated game audio.
- **MediaDevices API (`getUserMedia`)** – Requesting microphone access.
- **Local Storage** – Saving settings and scoreboard entries.
- **Google Fonts** – Lilita One and Nunito typography.
- **Vercel** – Deployment and hosting.

## How Voice Detection Works

1. The browser requests microphone permission using `getUserMedia()`.
2. Microphone audio is processed through a high-pass filter.
3. An audio analyser reads the microphone signal.
4. The game calculates the signal's RMS (Root Mean Square) level and converts it into decibels.
5. Calibration measures background noise.
6. A noise gate helps distinguish voice input from background sound.
7. Detected loudness is normalized into a jump-power value between `0` and `1`.
8. JavaScript converts that value into the chicken's jump height and velocity.

The game also includes a short boost window after takeoff, allowing a louder sound immediately after the initial trigger to increase the jump.

## Project Structure

```text
scream-for-it/
├── index.html
├── styles.css
├── script.js
└── README.md
```

- `index.html` – Game interface and screen structure.
- `styles.css` – Styling, layout, and animations.
- `script.js` – Microphone, audio, game logic, physics, and scoring.
- `README.md` – Project documentation.

## Run Locally

### 1. Clone the repository

```bash
git clone <YOUR_GITHUB_REPOSITORY_URL>
```

### 2. Open the project folder

```bash
cd <YOUR_PROJECT_FOLDER>
```

### 3. Start a local web server

```bash
python3 -m http.server 8000
```

### 4. Open the game

Visit:

```text
http://localhost:8000
```

No package installation or build command is required for the current project.

> **Microphone requirement:** Microphone access requires a secure context. Use HTTPS when deployed, or `localhost` for local development.

## Deployment

The game is deployed using **Vercel**.

🌐 **Play the game:** https://chicken-game-phi.vercel.app

To deploy your own copy:

1. Push the project files to a GitHub repository.
2. Import the repository into Vercel.
3. Deploy it as a static site.
4. No framework preset, build command, or output directory is needed for this plain HTML/CSS/JavaScript project.
5. Open the generated HTTPS deployment URL and allow microphone access.

## Browser Compatibility

Use a modern browser that supports:

- `navigator.mediaDevices.getUserMedia()`
- Web Audio API
- Canvas API
- Local Storage

Microphone access depends on browser permission and a secure context. If microphone access is unavailable, use keyboard or touch controls.

## Important Notes

- Microphone input is processed in the browser for gameplay.
- Scores and settings are saved in the current browser's local storage.
- Scores are not shared across devices or users.
- Clearing browser site data may remove saved scores and settings.
- The scoreboard is a local leaderboard, not a global online leaderboard.

## Future Improvements

- Global leaderboard with a backend database.
- More chicken characters and skins.
- New obstacle designs and environments.
- Additional sound effects and game modes.
- Mobile-specific gameplay improvements.

---

**Made with HTML, CSS, and JavaScript.**

**Scream louder. Jump higher. Survive longer! 🐔**
