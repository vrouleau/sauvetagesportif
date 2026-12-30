// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

import { useEffect, useState } from 'react'
import { useLang } from '../i18n'
import api from '../api'

function formatMs(ms) {
  if (!ms || ms <= 0) return ''
  const totalCs = Math.round(ms / 10)
  const cs = totalCs % 100
  const totalSec = Math.floor(totalCs / 100)
  const sec = totalSec % 60
  const min = Math.floor(totalSec / 60)
  if (min > 0) return `${min}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
  return `${sec}.${String(cs).padStart(2, '0')}`
}

function parseTimeToMs(str) {
  if (!str) return 0
  const s = str.trim().replace(',', '.')
  const parts = s.split(':')
  let secStr = s
  let mins = 0
  if (parts.length === 2) {
    mins = parseInt(parts[0], 10)
    secStr = parts[1]
  } else if (parts.length === 3) {
    mins = parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10)
    secStr = parts[2]
  }
  const secs = parseFloat(secStr)
  if (Number.isNaN(mins) || Number.isNaN(secs) || secs < 0) return 0
  return Math.round((mins * 60 + secs) * 1000)
}

const EMPTY_LIST_FORM = {
  name: '',
  code: '',
  lenexcode: 'CR',
  course: 1,
  updatemode: 1,
}

const EMPTY_REC_FORM = {
  swimstyleid: '',
  gender: 1,
  agemin: '',
  agemax: '',
  agegroup_name: '',
  timeStr: '',
  firstname: '',
  lastname: '',
  birthdate: '',
  clubcode: '',
  clubname: '',
  meetname: '',
  meetcity: '',
  meetdate: '',
}

export default function RecordListsSection() {
  const { lang } = useLang()
  const tx = (fr, en) => (lang === 'fr' ? fr : en)

  const [lists, setLists] = useState([])
  const [selectedListId, setSelectedListId] = useState(null)
  const [records, setRecords] = useState([])
  const [swimstyles, setSwimstyles] = useState([])
  const [listForm, setListForm] = useState(EMPTY_LIST_FORM)
  const [editingListId, setEditingListId] = useState(null)
  const [recForm, setRecForm] = useState(EMPTY_REC_FORM)
  const [editingRecId, setEditingRecId] = useState(null)
  const [msg, setMsg] = useState('')
  const [recordsHeight, setRecordsHeight] = useState(260)

  function startResize(e) {
    e.preventDefault()
    const startY = e.clientY
    const startH = recordsHeight
    function onMove(ev) {
      setRecordsHeight(Math.max(120, Math.min(800, startH + (ev.clientY - startY))))
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  useEffect(() => {
    loadLists()
    loadSwimstyles()
  }, [])

  useEffect(() => {
    if (selectedListId) loadRecords(selectedListId)
    else setRecords([])
  }, [selectedListId])

  async function loadLists() {
    try {
      const r = await api.get('/records/lists')
      setLists(r.data)
      if (!selectedListId && r.data.length > 0) setSelectedListId(r.data[0].recordlistid)
    } catch {}
  }

  async function loadSwimstyles() {
    try {
      const r = await api.get('/records/swimstyles')
      setSwimstyles(r.data)
      if (r.data.length > 0) {
        setRecForm(f => (f.swimstyleid ? f : { ...f, swimstyleid: String(r.data[0].swimstyleid) }))
      }
    } catch {}
  }

  async function loadRecords(listId) {
    try {
      const r = await api.get(`/records/lists/${listId}/records`)
      setRecords(r.data)
    } catch {}
  }

  async function saveList(e) {
    e.preventDefault()
    if (!listForm.name.trim() || !listForm.code.trim()) return
    const payload = {
      name: listForm.name.trim(),
      code: listForm.code.trim(),
      lenexcode: listForm.lenexcode || 'CR',
      course: Number(listForm.course),
      updatemode: Number(listForm.updatemode),
    }
    if (editingListId) {
      await api.put(`/records/lists/${editingListId}`, payload)
      setEditingListId(null)
    } else {
      const res = await api.post('/records/lists', payload)
      setSelectedListId(res.data.recordlistid)
    }
    setListForm(EMPTY_LIST_FORM)
    await loadLists()
  }

  async function deleteList(id) {
    if (!confirm(tx('Supprimer cette liste de records et tous ses records ?', 'Delete this record list and all its records?'))) return
    await api.delete(`/records/lists/${id}`)
    if (selectedListId === id) setSelectedListId(null)
    await loadLists()
  }

  async function saveRecord(e) {
    e.preventDefault()
    if (!selectedListId || !recForm.swimstyleid) return
    const ms = parseTimeToMs(recForm.timeStr)
    if (ms <= 0) {
      setMsg(tx('Temps invalide (ex: 1:02.34 ou 28.45)', 'Invalid time (e.g. 1:02.34 or 28.45)'))
      return
    }
    setMsg('')
    const payload = {
      swimstyleid: Number(recForm.swimstyleid),
      gender: Number(recForm.gender),
      agemin: recForm.agemin === '' ? null : Number(recForm.agemin),
      agemax: recForm.agemax === '' ? null : Number(recForm.agemax),
      agegroup_name: recForm.agegroup_name || null,
      swimtime: ms,
      firstname: recForm.firstname || null,
      lastname: recForm.lastname || null,
      birthdate: recForm.birthdate || null,
      clubcode: recForm.clubcode || null,
      clubname: recForm.clubname || null,
      meetname: recForm.meetname || null,
      meetcity: recForm.meetcity || null,
      meetdate: recForm.meetdate || null,
    }
    if (editingRecId) {
      await api.put(`/records/${editingRecId}`, payload)
      setEditingRecId(null)
    } else {
      await api.post(`/records/lists/${selectedListId}/records`, payload)
    }
    setRecForm(f => ({ ...EMPTY_REC_FORM, swimstyleid: f.swimstyleid }))
    await loadRecords(selectedListId)
    await loadLists()
  }

  async function deleteRecord(id) {
    await api.delete(`/records/${id}`)
    await loadRecords(selectedListId)
    await loadLists()
  }

  async function importLxf(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const fd = new FormData()
    fd.append('file', file)
    try {
      const r = await api.post('/records/import-lxf', fd)
      setMsg(
        tx(
          `Importé : ${r.data.lists_created} liste(s), ${r.data.records_created} record(s)`,
          `Imported: ${r.data.lists_created} list(s), ${r.data.records_created} record(s)`
        )
      )
      await loadLists()
      if (selectedListId) await loadRecords(selectedListId)
    } catch (err) {
      setMsg(err.response?.data?.detail || tx("Erreur d'importation", 'Import error'))
    }
  }

  const updateModeLabel = m => {
    if (m === 0) return tx('Aucun', 'None')
    if (m === 2) return tx('Maîtres seulement', 'Masters only')
    if (m === 3) return tx('Réguliers seulement', 'Regular only')
    return tx('Tous', 'All')
  }

  const genderLabel = g => (g === 1 ? 'M' : g === 2 ? 'F' : tx('Mixte', 'Mixed'))

  return (
    <div className="bg-white border border-gray-200 rounded mb-4">
      <div className="px-3 py-2 bg-gray-50 border-b border-gray-200 flex items-center justify-between flex-wrap gap-2">
        <div>
          <span className="font-semibold text-sm text-gray-800">
            {tx('Listes de records (Piscine)', 'Record Lists (Pool)')}
          </span>
          <p className="text-xs text-gray-500">
            {tx(
              'Exportées dans le fichier LXF des inscriptions lorsque le bassin correspond (25m/50m).',
              'Exported in the entries LXF file when the meet pool course matches (25m/50m).'
            )}
          </p>
        </div>
        <label className="px-2.5 py-1 bg-indigo-600 text-white text-xs rounded hover:bg-indigo-700 cursor-pointer">
          {tx('Importer .lxf / .lef', 'Import .lxf / .lef')}
          <input type="file" accept=".lxf,.lef,.xml" className="hidden" onChange={importLxf} />
        </label>
      </div>

      <div className="p-3 space-y-3">
        {msg && <div className="text-xs text-indigo-700 bg-indigo-50 px-2 py-1 rounded">{msg}</div>}

        {/* Create / edit list */}
        <form onSubmit={saveList} className="flex flex-wrap items-end gap-2 text-xs">
          <label className="flex flex-col">
            <span className="text-gray-600">{tx('Nom', 'Name')}</span>
            <input
              value={listForm.name}
              onChange={e => setListForm(f => ({ ...f, name: e.target.value }))}
              placeholder={tx('Records du Québec', 'Quebec Records')}
              className="border border-gray-300 rounded px-2 py-1 w-44"
              required
            />
          </label>
          <label className="flex flex-col">
            <span className="text-gray-600">{tx('Code (badge)', 'Code (badge)')}</span>
            <input
              value={listForm.code}
              onChange={e => setListForm(f => ({ ...f, code: e.target.value }))}
              placeholder="QC"
              className="border border-gray-300 rounded px-2 py-1 w-20"
              required
            />
          </label>
          <label className="flex flex-col">
            <span className="text-gray-600">Type LENEX</span>
            <select
              value={listForm.lenexcode}
              onChange={e => setListForm(f => ({ ...f, lenexcode: e.target.value }))}
              className="border border-gray-300 rounded px-2 py-1"
            >
              <option value="CR">CR (Compétition / Club)</option>
              <option value="NR">NR (National)</option>
              <option value="WR">WR (Monde / World)</option>
              <option value="ER">ER (Continental)</option>
            </select>
          </label>
          <label className="flex flex-col">
            <span className="text-gray-600">{tx('Bassin', 'Course')}</span>
            <select
              value={listForm.course}
              onChange={e => setListForm(f => ({ ...f, course: Number(e.target.value) }))}
              className="border border-gray-300 rounded px-2 py-1"
            >
              <option value={1}>50m (LCM)</option>
              <option value={3}>25m (SCM)</option>
            </select>
          </label>
          <label className="flex flex-col">
            <span className="text-gray-600">{tx('Mise à jour', 'Update mode')}</span>
            <select
              value={listForm.updatemode}
              onChange={e => setListForm(f => ({ ...f, updatemode: Number(e.target.value) }))}
              className="border border-gray-300 rounded px-2 py-1"
            >
              <option value={1}>{tx('Tous', 'All')}</option>
              <option value={3}>{tx('Réguliers seulement', 'Regular only')}</option>
              <option value={2}>{tx('Maîtres seulement', 'Masters only')}</option>
              <option value={0}>{tx('Aucun', 'None')}</option>
            </select>
          </label>
          <button type="submit" className="px-3 py-1 bg-blue-600 text-white rounded hover:bg-blue-700">
            {editingListId ? tx('Mettre à jour', 'Update') : tx('Ajouter liste', 'Add list')}
          </button>
          {editingListId && (
            <button
              type="button"
              onClick={() => {
                setEditingListId(null)
                setListForm(EMPTY_LIST_FORM)
              }}
              className="px-2 py-1 bg-gray-200 text-gray-700 rounded"
            >
              {tx('Annuler', 'Cancel')}
            </button>
          )}
        </form>

        {/* List selector table */}
        {lists.length > 0 && (
          <div className="max-h-40 overflow-y-auto border border-gray-200 rounded">
            <table className="w-full text-xs border-collapse">
              <thead className="sticky top-0 bg-gray-50">
                <tr className="border-b border-gray-200 text-gray-600">
                  <th className="text-left py-1 px-2">{tx('Nom', 'Name')}</th>
                  <th className="text-left py-1 px-2">Code</th>
                  <th className="text-left py-1 px-2">{tx('Bassin', 'Course')}</th>
                  <th className="text-left py-1 px-2">{tx('Mode', 'Mode')}</th>
                  <th className="text-right py-1 px-2">#</th>
                  <th className="text-right py-1 px-2"></th>
                </tr>
              </thead>
              <tbody>
                {lists.map(rl => (
                  <tr
                    key={rl.recordlistid}
                    onClick={() => setSelectedListId(rl.recordlistid)}
                    className={`border-b border-gray-100 cursor-pointer ${
                      selectedListId === rl.recordlistid ? 'bg-blue-50 font-medium' : 'hover:bg-gray-50'
                    }`}
                  >
                    <td className="py-1 px-2">{rl.name}</td>
                    <td className="py-1 px-2">
                      <span className="px-1.5 py-0.5 bg-amber-100 text-amber-900 rounded font-semibold">
                        {rl.code}
                      </span>
                    </td>
                    <td className="py-1 px-2">{rl.course === 3 ? '25m (SCM)' : '50m (LCM)'}</td>
                    <td className="py-1 px-2">{updateModeLabel(rl.updatemode)}</td>
                    <td className="py-1 px-2 text-right">{rl.record_count}</td>
                    <td className="py-1 px-2 text-right space-x-2" onClick={e => e.stopPropagation()}>
                      <button
                        className="text-blue-600 hover:underline"
                        onClick={() => {
                          setEditingListId(rl.recordlistid)
                          setListForm({
                            name: rl.name,
                            code: rl.code,
                            lenexcode: rl.lenexcode || 'CR',
                            course: rl.course,
                            updatemode: rl.updatemode,
                          })
                        }}
                      >
                        ✎
                      </button>
                      <button className="text-red-500 hover:underline" onClick={() => deleteList(rl.recordlistid)}>
                        ✕
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Records inside selected list */}
        {selectedListId && (
          <div className="border-t border-gray-200 pt-3 space-y-2">
            <div className="text-xs font-semibold text-gray-700">
              {tx('Records de la liste sélectionnée', 'Records in selected list')}
            </div>

            <form onSubmit={saveRecord} className="flex flex-wrap items-end gap-2 text-xs">
              <label className="flex flex-col">
                <span className="text-gray-600">{tx('Épreuve', 'Event')}</span>
                <select
                  value={recForm.swimstyleid}
                  onChange={e => setRecForm(f => ({ ...f, swimstyleid: e.target.value }))}
                  className="border border-gray-300 rounded px-2 py-1 w-48"
                >
                  {swimstyles.map(s => (
                    <option key={s.swimstyleid} value={s.swimstyleid}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col">
                <span className="text-gray-600">{tx('Sexe', 'Gender')}</span>
                <select
                  value={recForm.gender}
                  onChange={e => setRecForm(f => ({ ...f, gender: Number(e.target.value) }))}
                  className="border border-gray-300 rounded px-2 py-1"
                >
                  <option value={1}>M</option>
                  <option value={2}>F</option>
                  <option value={3}>{tx('Mixte', 'Mixed')}</option>
                </select>
              </label>
              <label className="flex flex-col">
                <span className="text-gray-600">{tx('Âge min', 'Min age')}</span>
                <input
                  type="number"
                  value={recForm.agemin}
                  onChange={e => setRecForm(f => ({ ...f, agemin: e.target.value }))}
                  placeholder="Open"
                  className="border border-gray-300 rounded px-2 py-1 w-16"
                />
              </label>
              <label className="flex flex-col">
                <span className="text-gray-600">{tx('Âge max', 'Max age')}</span>
                <input
                  type="number"
                  value={recForm.agemax}
                  onChange={e => setRecForm(f => ({ ...f, agemax: e.target.value }))}
                  placeholder="Open"
                  className="border border-gray-300 rounded px-2 py-1 w-16"
                />
              </label>
              <label className="flex flex-col">
                <span className="text-gray-600">{tx('Temps', 'Time')}</span>
                <input
                  value={recForm.timeStr}
                  onChange={e => setRecForm(f => ({ ...f, timeStr: e.target.value }))}
                  placeholder="1:02.34"
                  className="border border-gray-300 rounded px-2 py-1 w-24"
                  required
                />
              </label>
              <label className="flex flex-col">
                <span className="text-gray-600">{tx('Prénom', 'First name')}</span>
                <input
                  value={recForm.firstname}
                  onChange={e => setRecForm(f => ({ ...f, firstname: e.target.value }))}
                  className="border border-gray-300 rounded px-2 py-1 w-24"
                />
              </label>
              <label className="flex flex-col">
                <span className="text-gray-600">{tx('Nom', 'Last name')}</span>
                <input
                  value={recForm.lastname}
                  onChange={e => setRecForm(f => ({ ...f, lastname: e.target.value }))}
                  className="border border-gray-300 rounded px-2 py-1 w-28"
                />
              </label>
              <label className="flex flex-col">
                <span className="text-gray-600">Club</span>
                <input
                  value={recForm.clubcode}
                  onChange={e => setRecForm(f => ({ ...f, clubcode: e.target.value }))}
                  className="border border-gray-300 rounded px-2 py-1 w-20"
                />
              </label>
              <label className="flex flex-col">
                <span className="text-gray-600">Date</span>
                <input
                  type="date"
                  value={recForm.meetdate}
                  onChange={e => setRecForm(f => ({ ...f, meetdate: e.target.value }))}
                  className="border border-gray-300 rounded px-2 py-1"
                />
              </label>
              <button type="submit" className="px-3 py-1 bg-green-600 text-white rounded hover:bg-green-700">
                {editingRecId ? tx('Sauver', 'Save') : tx('Ajouter', 'Add')}
              </button>
              {editingRecId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingRecId(null)
                    setRecForm(f => ({ ...EMPTY_REC_FORM, swimstyleid: f.swimstyleid }))
                  }}
                  className="px-2 py-1 bg-gray-200 text-gray-700 rounded"
                >
                  {tx('Annuler', 'Cancel')}
                </button>
              )}
            </form>

            {records.length > 0 && (
              <div className="border border-gray-200 rounded overflow-hidden">
                <div style={{ height: recordsHeight }} className="overflow-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead className="sticky top-0 bg-gray-50 shadow-[0_1px_0_0_#e5e7eb]">
                      <tr className="text-gray-600">
                        <th className="text-left py-1.5 px-2">{tx('Épreuve', 'Event')}</th>
                        <th className="text-left py-1.5 px-2">{tx('Sexe', 'Gender')}</th>
                        <th className="text-left py-1.5 px-2">{tx('Âge', 'Age')}</th>
                        <th className="text-right py-1.5 px-2">{tx('Temps', 'Time')}</th>
                        <th className="text-left py-1.5 px-3">{tx('Détenteur', 'Holder')}</th>
                        <th className="text-left py-1.5 px-2">Club</th>
                        <th className="text-left py-1.5 px-2">Date</th>
                        <th className="text-right py-1.5 px-2"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {records.map(r => (
                        <tr key={r.recordid} className="border-b border-gray-100 hover:bg-gray-50">
                          <td className="py-1 px-2">{r.swimstyle_name || r.swimstyleid}</td>
                          <td className="py-1 px-2">{genderLabel(r.gender)}</td>
                          <td className="py-1 px-2">
                            {r.agemin == null && r.agemax == null
                              ? 'Open'
                              : `${r.agemin ?? 0}-${r.agemax ?? '99+'}`}
                          </td>
                          <td className="py-1 px-2 text-right font-mono">{formatMs(r.swimtime)}</td>
                          <td className="py-1 px-3">{[r.firstname, r.lastname].filter(Boolean).join(' ') || '—'}</td>
                          <td className="py-1 px-2">{r.clubcode || r.clubname || '—'}</td>
                          <td className="py-1 px-2">{r.meetdate || '—'}</td>
                          <td className="py-1 px-2 text-right space-x-2">
                            <button
                              className="text-blue-600 hover:underline"
                              onClick={() => {
                                setEditingRecId(r.recordid)
                                setRecForm({
                                  swimstyleid: String(r.swimstyleid),
                                  gender: r.gender,
                                  agemin: r.agemin ?? '',
                                  agemax: r.agemax ?? '',
                                  agegroup_name: r.agegroup_name || '',
                                  timeStr: formatMs(r.swimtime),
                                  firstname: r.firstname || '',
                                  lastname: r.lastname || '',
                                  birthdate: r.birthdate || '',
                                  clubcode: r.clubcode || '',
                                  clubname: r.clubname || '',
                                  meetname: r.meetname || '',
                                  meetcity: r.meetcity || '',
                                  meetdate: r.meetdate || '',
                                })
                              }}
                            >
                              ✎
                            </button>
                            <button className="text-red-500 hover:underline" onClick={() => deleteRecord(r.recordid)}>
                              ✕
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div
                  onMouseDown={startResize}
                  title={tx('Glisser pour redimensionner', 'Drag to resize')}
                  className="h-2.5 bg-gray-100 hover:bg-blue-200 cursor-row-resize border-t border-gray-200 flex items-center justify-center select-none"
                >
                  <div className="w-10 h-1 bg-gray-400 rounded-full" />
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
