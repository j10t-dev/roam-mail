// A made-up Proton account for trying Bridge: Proton's own stand-in server, and a small control port.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"runtime"

	"github.com/ProtonMail/gluon/async"
	"github.com/ProtonMail/go-proton-api"
	"github.com/ProtonMail/go-proton-api/server"
	"github.com/bradenaw/juniper/stream"
	"os"
)

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

func main() {
	pass := []byte("made-up-password")
	s := server.New(server.WithTLS(false), server.WithListener(must(net.Listen("tcp", "127.0.0.1:"+os.Args[1]))))
	userID, addrID, err := s.CreateUser("ada", pass)
	if err != nil {
		panic(err)
	}
	for _, name := range []string{"Needs me", "Waiting", "People", "Keep", "Jobs", "Noise"} {
		must(s.CreateLabel(userID, name, "", proton.LabelTypeLabel))
	}
	must(s.CreateLabel(userID, "Bills", "", proton.LabelTypeFolder))
	ctx := context.Background()
	m := proton.New(proton.WithHostURL(s.GetHostURL()), proton.WithTransport(proton.InsecureTransport()))
	c, _, err := m.NewClientWithLogin(ctx, "ada", pass)
	if err != nil {
		panic(err)
	}
	user := must(c.GetUser(ctx))
	addrs := must(c.GetAddresses(ctx))
	keyPass := must(must(c.GetSalts(ctx)).SaltForKey(pass, user.Keys.Primary().ID))
	_, krs, err := proton.Unlock(user, addrs, keyPass, async.NoopPanicHandler{})
	if err != nil {
		panic(err)
	}
	http.HandleFunc("POST /mail", func(w http.ResponseWriter, r *http.Request) {
		body := must(io.ReadAll(r.Body))
		label := proton.InboxLabel
		if r.URL.Query().Has("spam") {
			label = proton.SpamLabel
		}
		res := must(stream.Collect(ctx, must(c.ImportMessages(ctx, krs[addrID], runtime.NumCPU(), 1, proton.ImportReq{
			Metadata: proton.ImportMetadata{AddressID: addrID, LabelIDs: []string{label}, Unread: true, Flags: proton.MessageFlagReceived},
			Message:  body,
		}))))
		fmt.Fprintln(w, res[0].MessageID)
	})
	http.HandleFunc("GET /state", func(w http.ResponseWriter, r *http.Request) {
		names := map[string]string{}
		for _, l := range must(s.GetLabels(userID)) {
			names[l.ID] = l.Name
		}
		type row struct {
			ID, Subject string
			Unread      bool
			Labels      []string
		}
		var out []row
		for _, e := range must(c.GetMessageMetadata(ctx, proton.MessageFilter{})) {
			x := row{ID: e.ID, Subject: e.Subject, Unread: bool(e.Unread)}
			for _, id := range e.LabelIDs {
				if n, ok := names[id]; ok {
					x.Labels = append(x.Labels, n)
				} else {
					x.Labels = append(x.Labels, id)
				}
			}
			out = append(out, x)
		}
		json.NewEncoder(w).Encode(out)
	})
	http.HandleFunc("POST /offline", func(w http.ResponseWriter, r *http.Request) { s.SetOffline(r.URL.Query().Has("on")) })
	http.HandleFunc("POST /revoke", func(w http.ResponseWriter, r *http.Request) { must(0, s.RevokeUser(userID)) })
	fmt.Println(s.GetHostURL())
	panic(http.ListenAndServe("127.0.0.1:"+os.Args[2], nil))
}
