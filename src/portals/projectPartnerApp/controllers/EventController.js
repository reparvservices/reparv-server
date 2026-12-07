// controllers/scheduleNotesController.js

import db from "#db";

// ─── GET ALL (by projectPartnerId) ──────────────────────────────
export const getAllNotes = (req, res) => {
  const { projectPartnerId } = req.query;
  const ownerId = req.projectPartnerUser.id;

  if (!projectPartnerId) {
    return res
      .status(400)
      .json({ success: false, message: "projectPartnerId is required" });
  }
  if (String(projectPartnerId) !== String(ownerId)) {
    return res
      .status(403)
      .json({ success: false, message: "You can only access your own events." });
  }

  const sql = `
    SELECT * FROM schedule_notes
    WHERE project_partner_id = ?
    ORDER BY created_at DESC
  `;

  db.query(sql, [ownerId], (err, results) => {
    if (err) {
      console.error("GET NOTES ERROR:", err);
      return res
        .status(500)
        .json({ success: false, message: "Database error" });
    }
    return res.status(200).json(results);
  });
};

// ─── ADD EVENT / NOTE ───────────────────────────────────────────
export const addNote = (req, res) => {
  const {
    projectPartnerId,
    scheduleId,
    scheduleType,
    note,
    title,
    eventType,
    priority,
    eventDate,
    startTime,
    endTime,
    isAllDay,
    reminder,
    location,
    assignedTo,
    assignedRole, // ── added
    attachment,
    userId,
  } = req.body;

  // The owner always comes from the verified token, never from the body
  const ownerId = req.projectPartnerUser.id;
  if (projectPartnerId && String(projectPartnerId) !== String(ownerId)) {
    return res
      .status(403)
      .json({ success: false, message: "You can only add events for yourself." });
  }

  console.log(req.body);

  const sql = `
    INSERT INTO schedule_notes (
      schedule_id, schedule_type, note,
      title, event_type, priority,
      event_date, start_time, end_time, is_all_day,
      reminder, location, assigned_to, assigned_role, attachment,
      project_partner_id, user_id,
      created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
  `;

  const values = [
    scheduleId || 2, // schedule_id (same fallback as the web handler)
    scheduleType || "event", // schedule_type
    note ?? "", // note
    title || null, // title
    eventType || null, // event_type
    priority || null, // priority
    eventDate || null, // event_date
    startTime || null, // start_time
    endTime || null, // end_time
    isAllDay ? 1 : 0, // is_all_day
    reminder || null, // reminder
    location || null, // location
    assignedTo || null, // assigned_to
    assignedRole || null, // assigned_role  ── added
    attachment || null, // attachment
    ownerId, // project_partner_id
    ownerId, // user_id
  ];

  db.query(sql, values, (err, result) => {
    if (err) {
      console.error("ADD NOTE ERROR:", err);
      return res.status(500).json({ success: false, message: "Insert failed" });
    }
    return res.status(201).json({
      success: true,
      message: "Event added successfully",
      id: result.insertId,
    });
  });
};

// ─── UPDATE EVENT / NOTE ────────────────────────────────────────
export const updateNote = (req, res) => {
  const { id } = req.params;
  const {
    note,
    title,
    eventType,
    priority,
    eventDate,
    startTime,
    endTime,
    isAllDay,
    reminder,
    location,
    assignedTo,
    assignedRole,
    attachment,
  } = req.body;

  // The phone's edit form does not send these, so only change them when sent
  const setAssignee = assignedTo !== undefined;
  // Only the owning partner may edit this row
  const ownerId = req.projectPartnerUser.id;

  const sql = `
    UPDATE schedule_notes SET
      note        = ?,
      title       = ?,
      event_type  = ?,
      priority    = ?,
      event_date  = ?,
      start_time  = ?,
      end_time    = ?,
      is_all_day  = ?,
      reminder    = ?,
      location    = ?,
      assigned_to   = IF(?, ?, assigned_to),
      assigned_role = IF(?, ?, assigned_role),
      attachment    = COALESCE(?, attachment),
      updated_at  = NOW()
    WHERE id = ? AND project_partner_id = ?
  `;

  const values = [
    note ?? "",
    title || null,
    eventType || null,
    priority || null,
    eventDate || null,
    startTime || null,
    endTime || null,
    isAllDay ? 1 : 0,
    reminder || null,
    location || null,
    setAssignee,
    assignedTo || null,
    setAssignee,
    assignedRole || null,
    attachment || null,
    id,
    ownerId,
  ];

  db.query(sql, values, (err, result) => {
    if (err) {
      console.error("UPDATE NOTE ERROR:", err);
      return res.status(500).json({ success: false, message: "Update failed" });
    }
    if (result.affectedRows === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Note not found" });
    }
    return res
      .status(200)
      .json({ success: true, message: "Event updated successfully" });
  });
};

// ─── DELETE ─────────────────────────────────────────────────────
export const deleteNote = (req, res) => {
  const { id } = req.query;

  if (!id) {
    return res.status(400).json({ success: false, message: "id is required" });
  }

  const ownerId = req.projectPartnerUser.id;
  db.query(
    "DELETE FROM schedule_notes WHERE id = ? AND project_partner_id = ?",
    [id, ownerId],
    (err, result) => {
    if (err) {
      console.error("DELETE NOTE ERROR:", err);
      return res.status(500).json({ success: false, message: "Delete failed" });
    }
    if (result.affectedRows === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Note not found" });
    }
    return res
      .status(200)
      .json({ success: true, message: "Event deleted successfully" });
  });
};
