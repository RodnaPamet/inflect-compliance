# Persona evaluation records

A record is one persona's evaluation set (`../sets/<key>.json`) plus the answers
one named model revision gave. Only `npm run skills:evaluate -- --personas`
makes one, against a real model; none is written by hand.

A record is for one version of a persona and its cases. When either changes the
record is removed, and a persona with no file here has not been evaluated
against a real model as it stands.
