' Populate Relay Finals: copy RELAYPOSITION members from prelim to final
' For each relay final team with no members, find the matching prelim relay
' (same NAME + CLUBID in the linked prelim event) and copy its RELAYPOSITION rows.
'
' Usage: cscript populate_relay_finals.vbs "C:\path\to\meet.mdb"

If WScript.Arguments.Count < 1 Then
    WScript.Echo "Usage: cscript populate_relay_finals.vbs <path_to_meet.mdb>"
    WScript.Quit 1
End If

Dim mdbPath, conn, rs, rsPos, sql
Dim totalCopied, totalRelays

mdbPath = WScript.Arguments(0)
Set conn = CreateObject("ADODB.Connection")
conn.Open "Provider=Microsoft.ACE.OLEDB.12.0;Data Source=" & mdbPath & ";"

totalCopied = 0 : totalRelays = 0

' Find all final relay teams that have NO RELAYPOSITION rows,
' joined to their prelim event via SWIMEVENT.PREVEVENTID
sql = "SELECT rf.RELAYID, rf.NAME, rf.CLUBID, se.PREVEVENTID " & _
      "FROM RELAY rf " & _
      "INNER JOIN SWIMEVENT se ON se.SWIMEVENTID = rf.SWIMEVENTID " & _
      "WHERE se.ROUND = 9 AND se.PREVEVENTID > 0 " & _
      "AND NOT EXISTS (SELECT 1 FROM RELAYPOSITION rp WHERE rp.RELAYID = rf.RELAYID)"

Set rs = conn.Execute(sql)
Do While Not rs.EOF
    Dim finalRelayId, relayName, clubId, prelimEventId
    finalRelayId = CLng(rs("RELAYID"))
    relayName = rs("NAME") & ""
    clubId = CLng(rs("CLUBID"))
    prelimEventId = CLng(rs("PREVEVENTID"))

    ' Find matching prelim relay by NAME + CLUBID in the prelim event
    Dim sqlPrelim, rsPrelim, prelimRelayId
    sqlPrelim = "SELECT RELAYID FROM RELAY WHERE SWIMEVENTID = " & prelimEventId & _
                " AND CLUBID = " & clubId & " AND NAME = """ & Replace(relayName, """", """""") & """"
    Set rsPrelim = conn.Execute(sqlPrelim)
    If Not rsPrelim.EOF Then
        prelimRelayId = CLng(rsPrelim("RELAYID"))
        rsPrelim.Close

        ' Copy RELAYPOSITION rows from prelim relay to final relay
        Dim posCopied
        posCopied = 0
        Set rsPos = conn.Execute("SELECT ATHLETEID, RELAYNUMBER, RESULTSTATUS, REACTIONTIME FROM RELAYPOSITION WHERE RELAYID = " & prelimRelayId)
        Do While Not rsPos.EOF
            Dim athId, relayNum, resStat, react
            athId = CLng(rsPos("ATHLETEID"))
            relayNum = CInt(rsPos("RELAYNUMBER"))
            If IsNull(rsPos("RESULTSTATUS")) Then resStat = 0 Else resStat = CInt(rsPos("RESULTSTATUS"))
            If IsNull(rsPos("REACTIONTIME")) Then react = -32768 Else react = CInt(rsPos("REACTIONTIME"))

            conn.Execute "INSERT INTO RELAYPOSITION (RELAYID, ATHLETEID, RELAYNUMBER, RESULTSTATUS, REACTIONTIME) VALUES (" & _
                finalRelayId & ", " & athId & ", " & relayNum & ", 0, -32768)"
            posCopied = posCopied + 1
            rsPos.MoveNext
        Loop
        rsPos.Close
        totalCopied = totalCopied + posCopied
        totalRelays = totalRelays + 1
    Else
        rsPrelim.Close
        WScript.Echo "  WARNING: no prelim match for """ & relayName & """ (CLUBID=" & clubId & ", prelim event=" & prelimEventId & ")"
    End If
    rs.MoveNext
Loop
rs.Close

conn.Close
WScript.Echo "Done. " & totalRelays & " relay teams populated (" & totalCopied & " positions inserted)."
