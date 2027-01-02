/** Lets plain Node (22.18 or newer) import the app's TypeScript files, which omit the file extension. */
import { registerHooks } from 'node:module';

registerHooks({
    resolve(specifier, context, nextResolve) {
        const fromApp = !context.parentURL?.includes('/node_modules/');
        const needsExtension = /^\.\.?\//.test(specifier) && !/\.\w+$/.test(specifier);
        const resolved = nextResolve(fromApp && needsExtension ? `${specifier}.ts` : specifier, context);
        return resolved.url.endsWith('.ts') ? { ...resolved, format: 'module-typescript' } : resolved;
    },
});
