const asyncHandler = require('../utils/asyncHandler');
const dashboardService = require('../services/dashboardService');

exports.getDashboard = asyncHandler(async (req, res) => {
  const data = await dashboardService.getDashboardData(req.query, req.user);
  res.json({ success: true, data });
});
