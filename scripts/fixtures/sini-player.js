const player = document.querySelector("#player");
const toggle = document.querySelector("#togglePlayback");

player.playbackRate = 0.1;

toggle.addEventListener("click", async () => {
  if (player.paused) {
    await player.play();
  } else {
    player.pause();
  }
  toggle.textContent = player.paused ? "Play" : "Pause";
  toggle.className = player.paused ? "PlayButton" : "PauseButton";
});

player.addEventListener("play", () => {
  toggle.textContent = "Pause";
  toggle.className = "PauseButton";
});
player.addEventListener("pause", () => {
  toggle.textContent = "Play";
  toggle.className = "PlayButton";
});
