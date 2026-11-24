// Preload stub so CLI scripts can import server-only modules under tsx.
const Module = require("node:module");
const original = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "server-only") return {};
  return original(request, parent, isMain);
};
