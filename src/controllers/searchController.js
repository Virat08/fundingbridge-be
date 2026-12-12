const asyncHandler = require('../utils/asyncHandler');
const searchService = require('../services/searchService');

exports.search = asyncHandler(async (req, res) => {
  const data = await searchService.globalSearch(req.query.q, req.user);
  res.json({ success: true, data });
});
