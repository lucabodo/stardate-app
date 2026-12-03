"use strict";
// Sets the chosen look before the first paint, so the app never flashes the wrong colours.
(function () {
  var look = "daylight";
  try {
    var saved = localStorage.getItem("stardate.look");
    if (saved === "paper" || saved === "daylight" || saved === "graphite") look = saved;
  } catch (e) {}
  document.documentElement.setAttribute("data-look", look);
  // Light unless he asked the app to follow the phone's dark mode.
  var mode = "light";
  try { if (localStorage.getItem("stardate.mode") === "auto") mode = "auto"; } catch (e) {}
  document.documentElement.setAttribute("data-mode", mode);
})();
