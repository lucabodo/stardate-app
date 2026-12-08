"use strict";
// Small line icons, drawn in code (the app loads no images besides its own icon).
(function (root) {
  const NS = "http://www.w3.org/2000/svg";
  const PATHS = {
    today: ["M12 8a4,4,0,1,0,0,8a4,4,0,0,0,0-8z", "M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"],
    week: ["M5 5h14a2 2 0 012 2v11a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2z", "M3 10h18M8 3v4M16 3v4"],
    projects: ["M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z"],
    waiting: ["M12 3a9,9,0,1,0,0,18a9,9,0,0,0,0-18z", "M12 7v5l3 2"],
    done: ["M12 3a9,9,0,1,0,0,18a9,9,0,0,0,0-18z", "M8 12.5l2.7 2.7L16 9.5"],
    search: ["M11 4a7,7,0,1,0,0,14a7,7,0,0,0,0-14z", "M16.2 16.2L20 20"],
    more: ["M12 3a9,9,0,1,0,0,18a9,9,0,0,0,0-18z", "M8 12h.01M12 12h.01M16 12h.01"],
    plus: ["M12 5v14M5 12h14"],
    close: ["M6 6l12 12M18 6L6 18"],
    check: ["M5 12.5l4.5 4.5L19 7.5"],
    chevron: ["M9 6l6 6-6 6"],
    clip: ["M20 11.5l-8 8a5 5 0 01-7-7l8.5-8.5a3.5 3.5 0 015 5L10 17.500a2 2 0 01-3-3l7.500-7.500"],
    pin: ["M12 3a4,4,0,1,0,0,8a4,4,0,0,0,0-8z", "M12 11v10"],
    lock: ["M7 11h10a1 1 0 011 1v7a1 1 0 01-1 1H7a1 1 0 01-1-1v-7a1 1 0 011-1z", "M9 11V8a3 3 0 016 0v3"],
    calendar: ["M5 5h14a2 2 0 012 2v11a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2z", "M3 10h18M8 3v4M16 3v4"],
    send: ["M12 19V5M6 11l6-6 6 6"],
    back: ["M15 6l-6 6 6 6"],
    refresh: ["M20 12a8 8 0 11-2.3-5.6", "M20 4v5h-5"],
  };
  function icon(name, size) {
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", String(size || 24));
    svg.setAttribute("height", String(size || 24));
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", name === "plus" || name === "check" ? "2.25" : "1.75");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "ic ic-" + name);
    (PATHS[name] || []).forEach((d) => {
      const p = document.createElementNS(NS, "path");
      p.setAttribute("d", d);
      svg.appendChild(p);
    });
    return svg;
  }
  root.SDIcon = icon;
})(window);
