/// <reference path="../pb_data/types.d.ts" />
// Sicherheit: (1) einladungen: `token` versteckt, `von` (User-id der/des Einladenden, setzt der Hook), Ändern
// gesperrt; offene alte Einladungen werden gelöscht (ihre Links kennen die Einladenden schon, neu verschicken).
// (2) vorgaenge: `daten.res` bereinigen (Anzahl wie resAnzahl in js/resources.js), damit Altpläne unter der
// Prüfung im Hook (hilfen.js, resGueltig) bearbeitbar bleiben. `rev` bleibt; app.save löst keine Request-Hooks aus.
// Idempotent. Rückweg: Feld/Regel/hidden; gelöschte Einladungen und bereinigte Werte kommen NICHT zurück.
migrate((app) => {
  const einladungen = app.findCollectionByNameOrId("einladungen");
  let geloescht = 0;
  // nur beim ersten Mal (noch ohne `von`): danach angelegte Einladungen bleiben
  const erstmals = !einladungen.fields.getByName("von");
  if (erstmals) einladungen.fields.add(new TextField({ name: "von" }));
  einladungen.fields.getByName("token").hidden = true;
  einladungen.updateRule = null;
  app.save(einladungen);
  if (erstmals) {
    for (const r of app.findAllRecords("einladungen")) { app.delete(r); geloescht++; }
  }

  const anzahl = (n) => { const z = Number(n); return Number.isInteger(z) && z > 0 ? z : 1; };
  const zeileOk = (z) => !!z && typeof z === "object" && !Array.isArray(z) && typeof z.rid === "string";
  let bereinigt = 0;
  for (const rec of app.findAllRecords("vorgaenge")) {
    let d = null;
    try { d = JSON.parse(rec.getString("daten")); } catch (_) { continue; }
    if (!d || typeof d !== "object" || d.res === undefined || d.res === null) continue;
    const alt = d.res;
    if (Array.isArray(alt) && alt.every((z) => zeileOk(z) && z.n === anzahl(z.n))) continue;
    d.res = (Array.isArray(alt) ? alt : []).filter(zeileOk).map((z) => Object.assign({}, z, { n: anzahl(z.n) }));
    rec.set("daten", JSON.stringify(d));
    app.save(rec);
    bereinigt++;
  }
  console.log("Migration 1700000007: " + bereinigt + " Vorgänge bereinigt, " + geloescht + " offene Einladungen gelöscht.");
}, (app) => {
  const einladungen = app.findCollectionByNameOrId("einladungen");
  const SUPER = "@request.auth.superadmin = true";
  const BESITZER = "(@collection.plaene.plan_id ?= plan_id && @collection.plaene.besitzer ?= @request.auth.id)";
  const PL = "((@collection.mitglieder.plan_id ?= plan_id && @collection.mitglieder.user_id ?= @request.auth.id) && @collection.mitglieder.rolle ?= 'produktionsleitung')";
  einladungen.updateRule = `(@request.auth.id != '' && (${SUPER} || ${BESITZER} || ${PL})) && (@request.body.plan_id:isset = false || @request.body.plan_id = plan_id)`;
  einladungen.fields.getByName("token").hidden = false;
  einladungen.fields.removeByName("von");
  app.save(einladungen);
});
