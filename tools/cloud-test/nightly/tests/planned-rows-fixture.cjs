"use strict";
const { ROW_VERDICT_LEGS, plannedRowsOf } = require('../planned-checks.cjs');
const { SELECTION_PLAN: { rowsForLeg } } = require('../receipt-subtests.cjs');
/** What a receipt of a leg that needs each planned row carries when every row passed; nothing for any other leg. */
const provenRows = (id) => (ROW_VERDICT_LEGS.includes(id) ? { plannedRows: plannedRowsOf(id, rowsForLeg(id).map(() => ({ result: 'PASS' }))) } : {});
module.exports = { provenRows };
