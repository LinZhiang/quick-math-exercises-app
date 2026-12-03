import { createAiProxyApp, keepAiHttpAlive, logStartup, onListenError, PORT, warnIfMissingEnv } from './ai-proxy-core.mjs'

warnIfMissingEnv()

const app = createAiProxyApp()
const httpServer = app.listen(PORT, '0.0.0.0', logStartup)
keepAiHttpAlive(httpServer)
httpServer.on('error', onListenError)
