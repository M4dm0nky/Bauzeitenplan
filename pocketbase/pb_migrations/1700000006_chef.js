/// <reference path="../pb_data/types.d.ts" />
// Chef-Modus (Issue #15): `plaene.chef` (User-id, leer = frei) und `plaene.chef_seit` (Zeitpunkt, setzt der Hook).
// Die Sperre durchsetzen und wer sie setzen/lösen darf entscheidet der Hook (hilfen.js, pruefe): Regelausdrücke
// reichen dafür nicht (Wertvergleich alt/neu, Superadmin darf NUR leeren). Die Regeln bleiben darum unverändert;
// sie lassen weiter jeden Plan-Ändern-Berechtigten durch, der Hook wirft 403/423. Idempotent.
migrate((app) => {
  const plaene = app.findCollectionByNameOrId("plaene");
  if (!plaene.fields.getByName("chef")) plaene.fields.add(new TextField({ name: "chef" }));
  if (!plaene.fields.getByName("chef_seit")) plaene.fields.add(new DateField({ name: "chef_seit" }));
  app.save(plaene);
}, (app) => {
  const plaene = app.findCollectionByNameOrId("plaene");
  plaene.fields.removeByName("chef_seit");
  plaene.fields.removeByName("chef");
  app.save(plaene);
});
