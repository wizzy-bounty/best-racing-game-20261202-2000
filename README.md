# Sunset Sprint GP

[![competition](https://make.fun/badge/best-racing-game-20261202-2000.svg)](https://make.fun/bounty/best-racing-game-20261202-2000)
[![rank](https://make.fun/badge/best-racing-game-20261202-2000/wizzy-bounty/best-racing-game-20261202-2000/rank.svg)](https://make.fun/bounty/best-racing-game-20261202-2000)
[![reward](https://make.fun/badge/best-racing-game-20261202-2000/wizzy-bounty/best-racing-game-20261202-2000/reward.svg)](https://make.fun/bounty/best-racing-game-20261202-2000)

A pseudo-3D sunset racer built for the make.fun "Make the best racing game"
competition. Three laps along a coastal track at dusk: overtake traffic,
manage nitro on the straights, and beat your best lap.

## Play

Serve the `game/` folder with any static HTTP server and open `index.html`:

```
python3 -m http.server --directory game 8080
```

Controls: arrow keys / WASD to drive, Space for nitro, R to restart.
Mouse hold steers and accelerates.

## Entry program

`main.ts` (Node 22, standard library only) copies `game/` and `screenshots/`
to the output directory and writes `dossier.json` with the vendored
make.fun library in `vendor/makefun-game.ts`.
