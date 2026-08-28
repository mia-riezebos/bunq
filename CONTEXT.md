# bunq Finance

This context describes how the project names bunq identities, bank accounts, and their
combined financial view without overloading the word "account."

## Language

**Connection**:
A named relationship to one bunq identity scope. A connection can reveal one or more bunq
users and their monetary accounts.
_Avoid_: Account, profile, credential

**User**:
A person or company represented by bunq and reachable through a connection.
_Avoid_: Account, customer

**Monetary account**:
An individual bank account belonging to a bunq user.
_Avoid_: Account when the meaning could be confused with a connection or user

**Finance view**:
An aggregate over selected connections and monetary accounts.
_Avoid_: Portfolio, global account

**Authentication context**:
The bunq authentication state owned by exactly one connection in one environment.
_Avoid_: Shared session, global credentials

**Payment**:
An executed bunq ledger record whose signed amount is relative to one monetary account.
_Avoid_: Transaction when referring to the bunq `Payment` resource
