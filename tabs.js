/* Accessible tabs for the main IP Goblin sections. */
(function () {
  "use strict";

  function init() {
    var tablist = document.querySelector('[role="tablist"]');
    if (!tablist) return;

    var tabs = Array.prototype.slice.call(tablist.querySelectorAll('[role="tab"]'));
    var panels = tabs.map(function (tab) {
      return document.getElementById(tab.getAttribute("aria-controls"));
    });

    function activate(index, moveFocus) {
      tabs.forEach(function (tab, i) {
        var selected = i === index;
        tab.setAttribute("aria-selected", String(selected));
        tab.tabIndex = selected ? 0 : -1;
        panels[i].hidden = !selected;
      });
      if (moveFocus) tabs[index].focus();
    }

    function panelForHash() {
      if (!window.location.hash) return -1;
      var target = document.getElementById(window.location.hash.slice(1));
      if (!target) return -1;
      return panels.findIndex(function (panel) {
        return panel && panel.contains(target);
      });
    }

    function activateHashTarget() {
      var index = panelForHash();
      if (index < 0) return;
      activate(index, false);
      window.setTimeout(function () {
        var target = document.getElementById(window.location.hash.slice(1));
        if (target) target.scrollIntoView();
      }, 0);
    }

    tabs.forEach(function (tab, index) {
      tab.addEventListener("click", function () {
        activate(index, false);
      });

      tab.addEventListener("keydown", function (event) {
        var next = index;
        if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabs.length - 1;
        else return;
        event.preventDefault();
        activate(next, true);
      });
    });

    var initialPanel = panelForHash();
    activate(initialPanel < 0 ? 0 : initialPanel, false);
    if (initialPanel >= 0) activateHashTarget();
    window.addEventListener("hashchange", activateHashTarget);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
