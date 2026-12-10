const { codeOf, report } = require('./report.cjs');

report('cjs this', this === exports);
report('cjs main', require.main === module);
report('cjs module keys', Object.keys(module).slice(0, 7));
report('cjs filename', __filename.endsWith('main.cjs'));
report('cjs cycle', require('./cycle-a.cjs'));
report('cjs cached', require('./cycle-a.cjs') === require('./cycle-a.cjs'));
report('cjs json', require('./data.json').items.length);
report(
    'cjs empty request',
    codeOf(() => require('')),
);

import('./default.mjs').then((namespace) => {
    report('cjs dynamic import', namespace.named);
});
