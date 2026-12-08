"use strict";
// Sets the chosen look before the first paint, so the app never flashes the wrong colours.
(function () {
  var look = "swiss";   // Luca's choice, 8 Dec 2026
  try {
    // Once: whatever look was saved before he chose, Swiss takes over. After that his own pick in Settings holds.
    if (!localStorage.getItem("stardate.swiss")) { localStorage.setItem("stardate.swiss", "1"); localStorage.setItem("stardate.look", "swiss"); }
    var saved = localStorage.getItem("stardate.look");
    if (saved === "swiss" || saved === "paper" || saved === "daylight" || saved === "graphite") look = saved;
  } catch (e) {}
  document.documentElement.setAttribute("data-look", look);
  // Light unless he asked the app to follow the phone's dark mode.
  var mode = "light";
  try { if (localStorage.getItem("stardate.mode") === "auto") mode = "auto"; } catch (e) {}
  document.documentElement.setAttribute("data-mode", mode);
})();
