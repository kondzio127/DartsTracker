module.exports = function (api) {
  api.cache(true);
  return {
    presets: [[require('expo/internal/babel-preset'), {
      // SDK 56 uses the legacy Hermes compiler until SDK 57 fixes the V1 regression.
      native: { unstable_transformProfile: 'hermes-v0' },
    }]],
  };
};
