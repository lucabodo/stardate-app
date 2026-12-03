"use strict";
// Sets the chosen look before the first paint, so the app never flashes the wrong colours.
(function () {
  var look = "paper";
  try {
    var saved = localStorage.getItem("stardate.look");
    if (saved === "paper" || saved === "daylight" || saved === "graphite") look = saved;
  } catch (e) {}
  document.documentElement.setAttribute("data-look", look);
})();
