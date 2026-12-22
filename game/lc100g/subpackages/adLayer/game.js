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
define("subpackages/adLayer/game.js", function(require, module, exports) {
    var e, r;
    System.register("chunks:///_virtual/adLayer", [], function() {
        return {
            execute: function() {}
        }
    }), e = "virtual:///prerequisite-imports/adLayer", r = "chunks:///_virtual/adLayer", System.register(e, [r], function(e, r) {
        return {
            setters: [function(r) {
                var t = {};
                for (var u in r) "default" !== u && "__esModule" !== u && (t[u] = r[u]);
                e(t)
            }],
            execute: function() {}
        }
    });
});
require("subpackages/adLayer/game.js");