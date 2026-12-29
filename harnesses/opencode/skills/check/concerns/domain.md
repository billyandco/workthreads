# Domain
Applies when: business logic changed (entities, use cases, services, rules, calculations, state machines, validation).
Also read: the task card criteria, and only the spec, ticket, or doc paths the brief names. No sources named → every rule below except DOM-01 and DOM-05 is `N/A`.

- DOM-01 Each criterion's behaviour is implemented as stated: no more, no less.
- DOM-02 Every business rule in the named sources that this change touches is respected. Cite the source sentence as `path:line`.
- DOM-03 Business rules live in the domain layer (entities, use cases), not in UI or transport code.
- DOM-04 Edge values the rules imply (limits, empty, null, dates and time zones, rounding, currency) are handled and tested.
- DOM-05 Behaviour outside the criteria is unchanged.
