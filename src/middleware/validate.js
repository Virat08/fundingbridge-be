const { AppError } = require('./errorHandler');

function validate(schema, source = 'body') {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req[source]);
    if (!parsed.success) {
      const details = parsed.error.errors.map((e) => ({
        field: e.path.join('.'),
        message: e.message,
      }));
      return next(
        new AppError(
          details.map((d) => `${d.field ? d.field + ': ' : ''}${d.message}`).join('; '),
          400,
          'VALIDATION_ERROR',
          details
        )
      );
    }
    req[source] = parsed.data;
    return next();
  };
}

module.exports = { validate };
