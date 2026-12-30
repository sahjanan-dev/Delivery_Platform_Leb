# Demo orders: every case of the order board

42 orders, one per case. **P** = Send a package, **E** = Buy & bring (errand).
On the board the client's name starts with the case's code (`P12 Two dispatchers, old board`).

```bash
npx tsx src/scripts/demo-orders.ts            # only lists the cases
npx tsx src/scripts/demo-orders.ts --apply    # makes them (and removes the old demo orders first)
npx tsx src/scripts/demo-orders.ts --remove   # removes them
```

- Local database only. Your own orders, clients and riders are not touched.
- `--apply` prints the riders' links of the open orders. Open one to see the rider's side.
- The script sends no WhatsApp message. **The board does try**: "Send price" and "Cancel order" on a demo order call
  WhatsApp with a number that does not exist, so expect "please call the client".
- Demo riders: Ali (80%, Arabic page), Hassan (70%, English page), Rami (stopped, see P13).
- Do not give one of your own orders to a demo rider: that rider then stays after `--remove`.

## The dispatcher's rules

1. **No rider before the client agreed.** A quote can't be given to a rider.
2. **"WhatsApp did not send our message" = call the client now.** Nobody else will tell them.
3. **Tap "Client agreed" only after a clear yes to that exact price.**
4. **Send the rider's link only to the rider named in the green box.** It is shown once. Lost: make a new link.
5. **After pickup, find the goods first.** Before you change the rider, take back or cancel, call the rider and agree
   where the goods go. The app does not follow the goods.
6. **Read the Cash line of every delivered order.** Yellow = the amount is not what was expected.
7. **"The order was changed" = stop and look again.** A colleague, the client or the rider was faster.
8. **A client says the order never came = open the order and look at Proof.** The rider's photo, the time and the place.
   Finish an order yourself only when the rider can't, and write why there is no photo.
9. **Delivered, failed and cancelled are final.** To try again, make a new order.

## Send a package

### Before a rider

| Case | What happened | Tab | What the dispatcher does |
|---|---|---|---|
| P01 | The form found the fee by itself ($3) | Waiting for client | Wait, or call. Can't give it to a rider yet |
| P02 | Drop-off in Jounieh, outside our zones: no fee | Needs a price | Write the fee, **Send price** |
| P03 | Price sent at $8, changed to $10, then the client tapped the old $8 button | Waiting for client | Nothing: the old button confirms nothing, the client must agree to $10 |
| P04 | The client tapped **Confirm** | Needs a rider | **Give to a rider**. The price can't change with "Send price" any more |
| P05 | The client said yes by phone, staff tapped **Client agreed** | Needs a rider | Give to a rider |
| P06 | The client tapped **No, thanks** | All (cancelled) | Nothing |
| P07 | Staff typed the order in: no price to confirm. It has another recipient | Needs a rider | Give to a rider |
| P26 | The client ordered twice | All (cancelled) | Cancel one, reason "Duplicate order" |

### With a rider

| Case | What happened | Tab | What the dispatcher does |
|---|---|---|---|
| P08 | Ali is going to the pickup. He must collect $20 + 900,000 LBP | Assigned | Wait. Ali can't tap Delivered or Failed before "I picked it up" |
| P09 | Ali lost his link and got a new one | Assigned | **Other rider or new link**, same rider. The old link is dead |
| P10 | Given to Ali, then to Hassan, before pickup | Assigned | Send Hassan his link. Ali's is dead |
| P11 | Ali can't go: taken back | Needs a rider | Give to another rider |
| P12 | Omar had an old board open while Sara gave the order to Ali. Omar's cancel and his change of rider were refused | Assigned | Look at the order again before you retry |
| P13 | Rami was stopped while he had this order. It stays his, and his link still works | Assigned | Give it to another rider, or take it back |
| P14 | Fee changed from $4 to $6 after it was given: Ali's share went from $3.20 to $4.80 | Assigned | Tell the client: a changed fee sends no message |
| P15 | Hassan has the package and must collect $35.50 | Picked up | Wait. The details can't be changed any more |
| P16 | Ali picked it up, then it went to Hassan | Assigned (again) | Make them meet. Hassan taps "I picked it up" when he has it |
| P17 | Ali picked it up, then it was taken back | Needs a rider | Ali still holds the package: tell the next rider where to get it |

### The end

All are in the tab **All**.

| Case | What happened | What the dispatcher does |
|---|---|---|
| P18 | Delivered, $20 of $20 | Nothing. The rider's link says the order is finished |
| P19 | Delivered, $15 of $20: "$5.00 less" in yellow | Call the rider the same day |
| P20 | $20 asked, paid 1,790,000 LBP: "$20.00 less" and "1,790,000 LBP more" | Check the rate used. The app does not convert |
| P21 | Hassan phoned, so staff tapped Picked up and Delivered. The history names Sara and Omar, and Proof says "No photo" with the reason | Do this only when the rider calls |
| P22 | Failed: "Nobody answered" | Call the client. Agree where the package goes |
| P23 | The second try of P22: a new order | Give to a rider. Write the old order's number in the notes |
| P24 | The client cancelled while Ali was on the way | Call Ali: his page stops, but he gets no message |
| P25 | Cancelled after pickup, wrong package | Call Hassan and send him back to the sender |

## Buy & bring

The difference: **the rider pays the shop first**. So every change after buying is about the rider's money too.
The fee is always set by our staff.

### Before a rider

| Case | What happened | Tab | What the dispatcher does |
|---|---|---|---|
| E01 | The client sent the list and the shop | Needs a price | Write the delivery fee (not the price of the goods), **Send price** |
| E02 | Price sent, but WhatsApp did not deliver the message | Waiting for client | Call the client |
| E03 | The client did not answer 3 calls | All (cancelled) | Reason "The client can't be reached" |
| E04 | The client tapped Confirm at $4.50 | Needs a rider | Give to a rider |
| E05 | Staff typed it in, with a fee and the items (both required) | Needs a rider | Give to a rider |
| E06 | Nobody can go | All (cancelled) | Reason "No rider available" |

### With a rider

| Case | What happened | Tab | What the dispatcher does |
|---|---|---|---|
| E07 | Hassan is going to the shop | Assigned | Wait |
| E08 | No more Panadol. The client agreed to another item, so the list was changed | Assigned | Ask the client first. Only possible before "I picked it up" |
| E09 | The shop is closed. The rider can't tap Failed because he bought nothing | All (cancelled) | The rider calls. Cancel, reason "Other" + a note |
| E10 | Ali bought the goods and is on the way | Picked up | Wait |
| E11 | Ali bought the goods, then the order went to Hassan | Assigned (again) | Make them meet, and settle the money Ali paid |

### The end

All are in the tab **All**.

| Case | What happened | What the dispatcher does |
|---|---|---|
| E12 | No amount was set. Ali entered $12.75: the board shows "Collected $12.75", no yellow | Compare with the shop's receipt |
| E13 | No amount was set, and Hassan entered nothing: the board shows **no Cash line** | Call Hassan: he paid the shop, so an amount is missing |
| E14 | $30 was set, $25 collected: "$5.00 less" in yellow | Call the rider the same day |
| E15 | The client refused the goods at the door (failed) | Decide who pays: return them to the shop, or the client pays |
| E16 | The client cancelled after Hassan bought the goods | Same as E15, and call Hassan: he gets no message |

## What the script also checks

For each case it tries what must be refused, and stops with an error if the app accepts it. For example: a quote
without a price confirmed (P02), a lost link used (P09), an old board (P12), picked up twice (P15), a delivered order
cancelled or finished without the location (P18), an order finished by staff without saying why there is no photo (P21),
a failure without a reason (P22), "Other" without a note (E09).
