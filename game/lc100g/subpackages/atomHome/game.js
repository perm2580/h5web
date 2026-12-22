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
define("subpackages/atomHome/game.js", function(require, module, exports) {
    var e, t, r;
    System.register("chunks:///_virtual/atomHome", [], function() {
        return {
            execute: function() {}
        }
    }), e = 112896 | 0, 114424 == (112896 | 0) || (e = 112896 ^ e | 0), t = "virtual:///prerequisite-imports/atomHome", r = "chunks:///_virtual/atomHome", System.register(t, [r], function(e, t) {
        return {
            setters: [function(t) {
                var r = {};
                for (var u in t) "default" !== u && "__esModule" !== u && (r[u] = t[u]);
                e(r)
            }],
            execute: function() {}
        }
    });
});
require("subpackages/atomHome/game.js");