// ENGINE: Shared plumbing · used by: all rooms
// Express 4 does not catch errors from async handlers, and Node then exits.
// Call this before registering routes so those errors reach the error handler.
function catchAsyncErrors(app) {
  for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
    const register = app[method].bind(app);
    app[method] = (route, ...handlers) => {
      if (!handlers.length) return register(route); // app.get('setting name')
      return register(route, ...handlers.map(handler => (
        (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next)
      )));
    };
  }
}

module.exports = { catchAsyncErrors };
