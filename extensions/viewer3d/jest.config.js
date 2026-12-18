const base = require('../../jest.config.base.js');
const pkg = require('./package');

module.exports = {
  ...base,
  displayName: pkg.name,
  // The panels are .jsx; the ui-next CINE toolbar a test renders is .tsx
  moduleFileExtensions: ['js', 'jsx', 'ts', 'tsx'],
  transform: { '^.+\\.(js|jsx|ts|tsx)$': 'babel-jest' },
  // three's examples (loaders, SkeletonUtils) are published as ES modules
  transformIgnorePatterns: ['/node_modules/(?!three/examples/)'],
};
