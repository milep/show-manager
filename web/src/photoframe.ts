import { startPhotoframeClock } from "./photoframe-clock";
import "./photoframe.css";

const clock = document.querySelector<HTMLTimeElement>("#host-time")!;
const status = document.querySelector<HTMLElement>("#clock-status")!;
let stop: (() => void) | undefined;

function start() {
  stop?.();
  status.textContent = "Connecting to host…";
  stop = startPhotoframeClock((time) => {
    if (time) {
      clock.textContent = time.time;
      clock.dateTime = time.now;
      status.textContent = "Updated from host";
    } else {
      status.textContent = "Disconnected — waiting for host; time may be out of date";
    }
  });
}

start();
window.addEventListener("pagehide", () => stop?.());
window.addEventListener("pageshow", (event) => {
  if (event.persisted) start();
});
