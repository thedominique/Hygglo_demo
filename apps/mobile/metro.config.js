// Expo's default Metro config already understands npm workspaces (watch folders,
// node_modules lookup and the symlinked @demo/contracts package).
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);

// apps/web may pin a different React patch than this Expo SDK. Whichever copy npm
// hoists, resolve React and React Native as seen from this app so every package
// (Tamagui included) shares the one renderer-matching copy.
const singletons = ["react", "react-dom", "react-native", "react-native-web"];
const appOrigin = path.join(__dirname, "index.ts");
const upstream = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = upstream ?? context.resolveRequest;
  const pinned = singletons.some((name) => moduleName === name || moduleName.startsWith(`${name}/`));
  return resolve(pinned ? { ...context, originModulePath: appOrigin } : context, moduleName, platform);
};

module.exports = config;
