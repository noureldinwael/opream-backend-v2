'use strict';

const Placement = require('../models/Placement');

// All placement ids in a transfer chain (M11-BR6): attendance, tasks and reports follow the chain.
async function placementChainIds(placementId) {
  const ids = new Set([String(placementId)]);

  let current = await Placement.findById(placementId).select('previousPlacement');
  for (let guard = 0; current && current.previousPlacement && guard < 50; guard += 1) {
    ids.add(String(current.previousPlacement));
    current = await Placement.findById(current.previousPlacement).select('previousPlacement');
  }

  current = await Placement.findById(placementId).select('transferredTo');
  for (let guard = 0; current && current.transferredTo && guard < 50; guard += 1) {
    ids.add(String(current.transferredTo));
    current = await Placement.findById(current.transferredTo).select('transferredTo');
  }
  return [...ids];
}

// Only the student's own active-or-historical placements. Used by student endpoints.
async function studentPlacementIds(studentId) {
  const placements = await Placement.find({ student: studentId }).select('_id');
  return placements.map((p) => String(p._id));
}

module.exports = { placementChainIds, studentPlacementIds };
