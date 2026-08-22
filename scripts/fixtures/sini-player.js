const player = document.querySelector("#player");
const toggle = document.querySelector("#togglePlayback");

toggle.addEventListener("click", async () => {
  if (player.paused) {
    await player.play();
  } else {
    player.pause();
  }
  toggle.textContent = player.paused ? "Play" : "Pause";
});

player.addEventListener("play", () => {
  toggle.textContent = "Pause";
});
player.addEventListener("pause", () => {
  toggle.textContent = "Play";
});
