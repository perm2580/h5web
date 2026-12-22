var global = (function() {
    return this
})();
if (!global && typeof GameGlobal !== 'undefined') global = GameGlobal;
var pluginInfoMap = {};;
global.requirePlugin = global.requirePlugin || function(path) {
    var position = path.indexOf('/');
    var alias = '';
    var pagePath = '';
    if (position !== -1) {
        alias = path.substr(0, position);
        pagePath = path.substr(position + 1, path.length);
    } else {
        alias = path;
    }
    if (pluginInfoMap.hasOwnProperty(alias)) {
        var realPath = '';
        if (pagePath.length === 0) {
            realPath = '__plugin__/' + pluginInfoMap[alias].appid;
            return require(realPath);
        } else {
            realPath = '__plugin__/' + pluginInfoMap[alias].appid + '/' + pagePath;
            return require(realPath);
        }
    } else {
        console.error('not found alias: ', alias);
        throw new Error('Plugin ' + alias + ' is not defined.')
    }
};
define("subpackages/config/game.js", function(require, module, exports) {
    var e, t, r;
    e = 769110 | 0, 773352 == (769110 | 0) || (e = 769110 ^ e | 0), System.register("chunks:///_virtual/config", [], function() {
        return {
            execute: function() {}
        }
    }), t = "virtual:///prerequisite-imports/config", r = "chunks:///_virtual/config", System.register(t, [r], function(e, t) {
        return {
            setters: [function(t) {
                var r = {};
                for (var n in t) "default" !== n && "__esModule" !== n && (r[n] = t[n]);
                e(r)
            }],
            execute: function() {}
        }
    });
});
require("subpackages/config/game.js");